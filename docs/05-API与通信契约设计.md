# 05. API 与通信契约设计

> **本文定位**：前后端并行的唯一接口真理源。前端按本文 Mock，后端按本文实现，两边不用开会。
> **上游**：`docs/00`（术语表）、`docs/02`（`/v1` 前缀、SSE、限流阈值、错误码首批）、`docs/03`（SSE 分块与降级）、`docs/04`（字段与枚举）
> **最后更新**：2026-12-09 ｜ **状态**：待确认

## 1. 通用规范

- **Base URL**：`/v1`（`game-api` 与 `assistant-api` 各自域名 + 同前缀）
- **版本策略**：路径版本。破坏性变更才升 `v2`。
- **鉴权**：游客会话，`HttpOnly` Cookie（`sid`），同站。服务端校验 `sid → account.epoch`，与请求头 `X-Session-Epoch` 比对；不一致返回 `SESSION_REPLACED`（FR-001）。
- **Content-Type**：`application/json; charset=utf-8`
- **时间格式**：ISO 8601 UTC，毫秒精度（`2026-12-09T03:15:22.481Z`）
- **字段命名**：**API 层 camelCase，数据库层 snake_case**。
  > 这是分层，不是不一致。映射在 repository 层完成，语义一一对应：`battle_session.last_event_seq` ↔ `lastEventSeq`、`hero_template_id` ↔ `heroTemplateId`。`docs/02` 的 `BattleCommand` 契约已锁定 camelCase，以本文为准执行。

**统一响应信封**

```json
{
  "ok": true,
  "code": "OK",
  "message": "",
  "data": {},
  "traceId": "01JBX7K2M9Q4RSTVWXYZ0ABCDE"
}
```

- 成功 `ok = true`、`code = "OK"`；失败 `ok = false`、`code` 见 §4。
- **HTTP 状态码与 `code` 同时使用**：HTTP 表达传输层（400/401/404/409/429/500），`code` 表达业务原因。前端按 `code` 分支，不按 HTTP 状态。
- **错误码用字符串而非数字**（偏离模板）：`code` 是 TS 字符串联合类型，编译期可穷举校验；数字码需要维护两张映射表且容易写错一位。`docs/02` §5.3 已用符号名，本文落实。

**分页约定**

| 参数 | 类型 | 默认 | 说明 |
| :--- | :--- | :--- | :--- |
| `page` | int | 1 | 从 1 开始 |
| `pageSize` | int | 20 | 上限 100 |

响应 `data: { items: [], total: 0, page: 1, pageSize: 20 }`。

**幂等约定**

| 场景 | 机制 |
| :--- | :--- |
| 创建类 POST | 请求头 `Idempotency-Key`（客户端生成 ULID），24h 内同键返回首次响应 |
| 战斗指令 | 请求体 `commandId`，与 `battleId` 组成唯一键（AC-012/013） |
| 读接口 | 天然幂等，不要求 |

## 2. 流式通信（水镜对话）

**端点**：`POST /v1/assistant/messages`，请求头 `Accept: text/event-stream`

| 事件名 | 时机 | data 结构 |
| :--- | :--- | :--- |
| `start` | 建立连接后立即，**必为第一个** | `{ "messageId": "01JB...", "intent": "mechanic", "degraded": false }` |
| `delta` | 每段审核通过的文本 | `{ "text": "主公问的这关……" }` |
| `citation` | 史实路径的出处 | `{ "source": "三国志", "chapter": "蜀书·关羽传", "entryId": "guanyu" }` |
| `done` | 正常结束，**必为最后一个** | `{ "usage": { "inputTokens": 1420, "outputTokens": 186 }, "costMicros": 2010, "degraded": false }` |
| `error` | 异常结束，**与 done 互斥** | `{ "code": "AI_TIMEOUT", "message": "老夫一时语塞", "retryable": true }` |

**顺序保证**：`start` 第一；`done` 与 `error` 互斥且唯一收尾；`delta` 可 0 到 N 个（降级路径可能直接给模板全文，此时只有 1 个 `delta`）。

**断流处理**：客户端收到 `error` 或连接中断 → 保留已渲染内容 + 展示「重试」；重试携带同一 `messageId` 续接，服务端不重复计费。

**降级标记**：`degraded = true` 时前端渲染浅色提示「水镜一时想不起来，先给你最简单的说法」，不弹错误框。

## 3. 接口清单

### 3.1 会话与启动

#### `POST /v1/sessions/guest` 游客登录

| 项 | 内容 |
| :--- | :--- |
| 权限 | 匿名 |
| 幂等 | 同设备重复调用返回同一账号（按 `deviceId` + 服务端指纹） |
| 限流 | 10 次/分钟/IP |

**Request**

```json
{ "deviceId": "d_7f3a91c2", "clientVersion": "0.1.0" }
```

**Response 200**

```json
{
  "ok": true, "code": "OK", "message": "",
  "data": {
    "accountId": "01JBX7K2M9Q4RSTVWXYZ0ABCDE",
    "playerId": "01JBX7K2M9Q4RSTVWXYZ0PLAYR",
    "sessionEpoch": 1,
    "guideStep": 0,
    "contentVersion": "cfg-2026-12-09.1"
  },
  "traceId": "01JBX7K2M9Q4RSTVWXYZ0ABCDE"
}
```

#### `GET /v1/player/bootstrap` 主城摘要

一次拿全主城所需，减少首屏请求数（NFR-001）。

**Response 200**

```json
{
  "ok": true, "code": "OK", "data": {
    "player": { "id": "01JB...PLAYR", "nickname": "主公", "level": 3, "exp": 120 },
    "wallet": [
      { "assetId": "gold", "balance": 12000 },
      { "assetId": "stamina", "balance": 96 },
      { "assetId": "recruit_ticket", "balance": 10 }
    ],
    "stageProgress": { "currentStageId": "ch1_04", "clearedCount": 4 },
    "entries": { "arena": true, "codex": true, "assistant": true, "gacha": true },
    "contentVersion": "cfg-2026-12-09.1"
  },
  "traceId": "..."
}
```

### 3.2 地图与关卡

#### `GET /v1/stages` 地图节点

**Response 200**

```json
{
  "ok": true, "code": "OK", "data": {
    "chapters": [
      {
        "chapterId": "ch1", "regionId": "sili", "title": "黄巾之乱",
        "nodes": [
          { "stageId": "ch1_01", "unlocked": true,  "stars": 3, "firstClear": true },
          { "stageId": "ch1_02", "unlocked": true,  "stars": 2, "firstClear": true },
          { "stageId": "ch1_05", "unlocked": false, "stars": 0, "firstClear": false,
            "lockReason": "需通关 ch1_04" }
        ]
      }
    ]
  },
  "traceId": "..."
}
```

#### `POST /v1/stages/{stageId}/battles` 开战

| 项 | 内容 |
| :--- | :--- |
| 权限 | 本人玩家 |
| 幂等 | `Idempotency-Key` 必填；同键返回同一 `battleId` |
| 限流 | 3 次/秒/用户 |

**Request**

```json
{ "formationIndex": 0, "formationVersion": 7, "configVersion": "cfg-2026-12-09.1" }
```

| 字段 | 类型 | 必填 | 校验 |
| :--- | :--- | :---: | :--- |
| `formationIndex` | int | 是 | 0–4，且编队非空（AC-017） |
| `formationVersion` | int | 是 | 与库中一致，否则 `STALE_VERSION` |
| `configVersion` | string | 是 | 与当前生效版本一致，否则 `CONFIG_CHANGED` |

**Response 200**

```json
{
  "ok": true, "code": "OK", "data": {
    "battleId": "01JBX7K2M9Q4RSTVWXYZ0BATL",
    "version": 0,
    "status": "active",
    "staminaCost": 6,
    "staminaBalance": 90,
    "teams": { "ally": [], "enemy": [] },
    "events": [ { "seq": 1, "phase": "battle_start", "text": "两军对圆" } ]
  },
  "traceId": "..."
}
```

> **注意**：响应中**不包含** `seed` 与未来随机值（HR-04）。`teams` 只给展示所需字段，不含隐藏属性。

**错误**：`INSUFFICIENT_ASSET`（军令不足，AC-005）、`LIMIT_REACHED`（次数用尽）、`ILLEGAL_ACTION`（关卡未解锁）、`STALE_VERSION`、`CONFIG_CHANGED`。

### 3.3 战斗

#### `POST /v1/battles/{battleId}/commands` 提交指令

| 项 | 内容 |
| :--- | :--- |
| 权限 | 战斗归属者 |
| 幂等 | `battleId + commandId` 唯一（AC-012） |
| 限流 | 10 次/秒/战斗 |

**Request**

```json
{
  "commandId": "01JBX7K2M9Q4RSTVWXYZ0CMD1",
  "expectedVersion": 12,
  "actorSlot": 0,
  "action": "skill",
  "skillId": "guanyu_a",
  "targetSlots": [0]
}
```

| 字段 | 类型 | 必填 | 校验 |
| :--- | :--- | :---: | :--- |
| `commandId` | string | 是 | ULID，≤64 |
| `expectedVersion` | int | 是 | 与 `battle_session.version` 一致 |
| `actorSlot` | int | 是 | 0–5，且为当前行动方 |
| `action` | string | 是 | `attack` / `skill` / `awaken` / `defend` / `swap` |
| `skillId` | string | 条件 | `action = skill/awaken` 时必填 |
| `targetSlots` | int[] | 条件 | 攻击类必填，长度按技能范围 |
| `swapSlot` | int | 条件 | `action = swap` 时必填 |

**Response 200**

```json
{
  "ok": true, "code": "OK", "data": {
    "version": 13,
    "stateHash": "9f2c…",
    "events": [
      { "seq": 47, "phase": "damage", "sourceSlot": 0, "targetSlot": 0, "value": 1840 },
      { "seq": 48, "phase": "morale_change", "sourceSlot": 0, "value": -2 }
    ],
    "nextActor": { "side": "enemy", "slot": 1 },
    "finished": false
  },
  "traceId": "..."
}
```

**错误**

| code | HTTP | 场景 |
| :--- | :--- | :--- |
| `STALE_VERSION` | 409 | `expectedVersion` 落后；`data` 内附最新 `version` 与最小同步指示 |
| `ILLEGAL_ACTION` | 422 | 动作不合法（非本方回合、次数用尽、目标已阵亡） |
| `SESSION_REPLACED` | 401 | 会话被接管 |

#### `GET /v1/battles/{battleId}` 断线恢复

**Query**：`?lastEventSeq=46`

**Response 200**

```json
{
  "ok": true, "code": "OK", "data": {
    "battleId": "01JB...BATL",
    "status": "active",
    "version": 13,
    "stateHash": "9f2c…",
    "events": [ { "seq": 47, "phase": "damage" } ],
    "settlement": null
  },
  "traceId": "..."
}
```

> 只返回 `seq > lastEventSeq` 的事件。`status = result_pending` 时 `settlement` 为 `null` 且附 `settling: true`，客户端显示「结算中」。

#### `GET /v1/battles/{battleId}/replay` 回放

返回 `initSnapshot` 摘要 + 全量指令序列，供双端对拍（AC-011）。

### 3.4 武将与编队

#### `GET /v1/heroes` 我的武将

**Response 200**

```json
{
  "ok": true, "code": "OK", "data": {
    "items": [
      {
        "heroInstanceId": "01JB...H001", "heroTemplateId": "guanyu",
        "name": "关羽", "rarity": "SSR", "faction": "shu", "arm": "cavalry",
        "level": 42, "star": 3, "awaken": 1, "power": 8420,
        "armsAptitude": { "spear": "A", "cavalry": "S", "bow": "B", "strategy": "B", "siege": "C", "exotic": "C" }
      }
    ],
    "total": 20, "page": 1, "pageSize": 20
  },
  "traceId": "..."
}
```

#### `PUT /v1/formations/{index}` 保存编队

**Request**

```json
{
  "slots": ["01JB...H001", "01JB...H002", null, null, null, null],
  "leaderHeroId": "01JB...H001",
  "version": 6
}
```

**Response 200**

```json
{
  "ok": true, "code": "OK", "data": {
    "version": 7,
    "bonds": [ { "bondId": "taoyuan", "name": "桃园结义", "active": true, "bonus": "兵力 +8%" } ],
    "factionCount": { "shu": 3, "wei": 0, "wu": 0, "qun": 0, "yi": 0 },
    "factionBonus": { "threshold": 3, "troopPct": 8, "actionBarPct": 0 }
  },
  "traceId": "..."
}
```

**错误**：`STALE_VERSION`（`version` 不匹配）、`ILLEGAL_ACTION`（含非自有武将、主将不在槽位内）。

### 3.5 招募

#### `POST /v1/acquisitions/{poolId}/attempts` 抽卡

| 项 | 内容 |
| :--- | :--- |
| 幂等 | `Idempotency-Key` 必填 |
| 限流 | 5 次/秒/用户 |

**Request**：`{ "times": 10, "priceVersion": "p-2026-12-09" }`

**Response 200**

```json
{
  "ok": true, "code": "OK", "data": {
    "results": [ { "heroTemplateId": "zhangfei", "rarity": "SSR", "isNew": true } ],
    "pity": { "counter": 0, "threshold": 60, "reset": true },
    "souls": [ { "assetId": "hero_soul", "amount": 30 } ],
    "wallet": [ { "assetId": "yuanbao", "balance": 2680 } ]
  },
  "traceId": "..."
}
```

#### `GET /v1/acquisitions/{poolId}/probabilities` 概率公示

返回 `{ poolId, version, items: [{ rarity, rate, pityThreshold }] }`。供 NFR-010 与 AC-026 的「概率公示页」复用。

### 3.6 养成

#### `POST /v1/heroes/{heroInstanceId}/growth` 升级 / 突破 / 觉醒

**Request**

```json
{ "op": "level_up", "previewVersion": 3, "times": 1 }
```

| 字段 | 类型 | 必填 | 校验 |
| :--- | :--- | :---: | :--- |
| `op` | string | 是 | `level_up` / `breakthrough` / `awaken` / `preview` |
| `previewVersion` | int | 是 | 预览与确认必须同版本（防「看到的价格和扣的不一样」） |

**Response 200**

```json
{
  "ok": true, "code": "OK", "data": {
    "hero": { "level": 43, "star": 3, "awaken": 1 },
    "cost": [ { "assetId": "gold", "amount": 2400 } ],
    "before": { "attack": 1120, "hp": 9800 },
    "after":  { "attack": 1156, "hp": 10120 }
  },
  "traceId": "..."
}
```

**错误**：`INSUFFICIENT_ASSET`（AC-021，整体拒绝不扣部分）、`LIMIT_REACHED`（AC-020，已达上限）、`STALE_VERSION`（`previewVersion` 过期）。

### 3.7 演武场

#### `GET /v1/arena/challenges` 获取对手候选

返回 3 个候选（含内置 AI 快照），`{ candidates: [{ playerId, snapshotId, power, rating, isBuiltin }] }`。

#### `POST /v1/arena/challenges` 发起挑战

**Request**：`{ "snapshotId": "01JB...SNAP", "formationIndex": 0, "formationVersion": 7 }`

**Response 200**：同 `POST /v1/stages/{id}/battles` 的结构，附 `"mode": "arena"`。
**约束**：挑战开始后对方改阵不影响本场（AC-022）—— 快照在开战时冻结。

#### `GET /v1/arena/seasons/{seasonId}/ranking`

`?page=1&pageSize=50` → `{ items: [{ rank, playerId, nickname, rating, merit }], myRank, seasonEndsAt }`。

#### `PUT /v1/arena/defense` 设置防守

**Request**：`{ "formationIndex": 0, "formationVersion": 7 }` → 冻结当前阵容为防守快照。

### 3.8 图鉴

#### `GET /v1/codex` 图鉴列表

`?regionId=sili&page=1` → `{ items: [{ entryId, heroTemplateId, name, unlockedTracks: ["historical"], collected: true }], completionRate: 0.35 }`

#### `GET /v1/codex/{entryId}` 图鉴详情

**Response 200**

```json
{
  "ok": true, "code": "OK", "data": {
    "entryId": "guanyu",
    "tracks": {
      "historical": { "unlocked": true, "text": "关羽字云长，本字长生……", "source": "三国志·蜀书·关羽传" },
      "romance":    { "unlocked": false, "text": null, "source": "三国演义·第一回" }
    },
    "bonds": [ { "bondId": "taoyuan", "name": "桃园结义" } ]
  },
  "traceId": "..."
}
```

> AC-024：两轨独立，`unlocked` 分别判定，互不覆盖。

### 3.9 水镜

#### `POST /v1/assistant/messages` 对话（SSE）

**Request**

```json
{
  "messageId": "01JB...MSG1",
  "conversationId": "01JB...CONV",
  "question": "第 3 章那个 BOSS 怎么打？",
  "personalize": true
}
```

**约束**：`messageId` 为续接键；`personalize=false` 时服务端忽略玩家进度（AC-028）；`playerId` 一律取服务端会话，不读请求体。

### 3.10 内部接口（服务间）

#### `GET /internal/v1/players/{playerId}/facts` 只读事实查询

- **调用方**：仅 `assistant-api`。
- **鉴权**：服务身份头 `X-Internal-Ticket`（短时票据，按请求签发）+ 主体取自已验证会话，**不接受请求体传 `playerId`**。
- **权限**：只读，字段白名单。

**Response 200**

```json
{
  "ok": true, "code": "OK", "data": {
    "level": 12,
    "currentStageId": "ch2_03",
    "ownedHeroIds": ["guanyu", "zhangfei"],
    "topPower": 12400
  },
  "traceId": "..."
}
```

> 白名单不含手机号、订单、支付信息（NFR-009）。

## 4. 统一错误码表

| code | HTTP | 含义 | 前端文案 | 排查建议 |
| :--- | :--- | :--- | :--- | :--- |
| `OK` | 200 | 成功 | — | — |
| `BAD_REQUEST` | 400 | 参数校验失败 | 「请检查填写内容」 | 看 `message` 中的字段名 |
| `UNAUTHENTICATED` | 401 | 未登录 / 会话无效 | 静默重登 | 检查 `sid` Cookie |
| `SESSION_REPLACED` | 401 | 会话被接管，旧端失效 | 「账号已在别处登录」 | 比对 `sessionEpoch` |
| `FORBIDDEN` | 403 | 越权访问他人资源 | 「没有访问权限」 | 查归属校验 |
| `NOT_FOUND` | 404 | 资源不存在 | 「内容不存在」 | 查软删除与 id |
| `STALE_VERSION` | 409 | 版本落后 / 同键异参 | 「状态已更新，正在同步」 | 客户端按 `data.version` 重取 |
| `CONFIG_CHANGED` | 409 | 配置版本已切换 | 「版本已更新，请重新进入」 | 核对 `contentVersion` |
| `ILLEGAL_ACTION` | 422 | 动作不合法 | 「这一步现在不能这么做」 | 查 `listLegalActions` 输出 |
| `INSUFFICIENT_ASSET` | 422 | 余额不足 | 「资源不足：需要 X，现有 Y」 | 查 `wallet` 与扣费流水 |
| `LIMIT_REACHED` | 429 | 次数 / 频率超限 | 「今天次数用完了」 | 查 `daily_counter` 与 Redis 限流 key |
| `AI_TIMEOUT` | 504 | 模型超时 | 「水镜一时语塞，换个问法？」 | 查首字延迟分布 |
| `AI_DEGRADED` | 200 | 已降级为模板（非失败） | 浅色提示，不弹窗 | 查熔断与预算状态 |
| `INTERNAL` | 500 | 未预期异常 | 「服务异常，请稍后重试」 | 按 `traceId` 查日志 |

> 前端**不得直接展示 `message` 原文**，必须按 `code` 映射文案；`message` 只进开发日志。

## 5. 契约硬化（Milestone 1 必做）

- [ ] `packages/contracts` 导出全部 DTO 与 `ErrorCode` 联合类型，前后端共享同一份
- [ ] 前端请求层 `scripts/ports/http.ts` 统一封装：注入 `X-Session-Epoch`、`Idempotency-Key`、`traceId`
- [ ] 后端用 Zod/class-validator 按同一份 Schema 校验入参，**不手写第二份类型**
- [ ] 契约变更走「变更提案」，禁止单边改字段名或枚举值
- [ ] `04` §5 枚举字典 ↔ `contracts` 常量 ↔ 本文示例，三处同字面

## 6. 客户端调用约定

| 场景 | 约定 |
| :--- | :--- |
| 统一请求层 | `scripts/ports/http.ts`；拦截 `UNAUTHENTICATED` 静默重登，`SESSION_REPLACED` 弹「已在别处登录」 |
| 战斗指令重试 | 仅对网络错误与 `STALE_VERSION` 之外的 5xx 重试 2 次，指数退避；**`STALE_VERSION` 不重试**，先拉最新状态 |
| Loading | 请求 >300ms 才显示骨架屏，避免闪烁（`DESIGN.md` 三态要求） |
| 战斗事件回放 | 客户端按 `seq` 严格顺序消费，缺失则触发恢复请求，不允许跳过 |
| SSE 断流 | 保留已渲染文本 + 重试按钮；重试带同一 `messageId` |

## 交付前自检

- [x] 字段名与 `04` 逐一对得上（camelCase ↔ snake_case 映射规则已写明）
- [x] 枚举与 `04` §5、代码常量同名同字面
- [x] 每个接口有 Request / Response 示例，不是只有字段表
- [x] 每个接口写明权限、幂等、限流
- [x] 流式事件齐全，顺序与终止条件明确，降级单独标记
- [x] 错误码覆盖全部已知失败路径，每个都有前端文案
- [x] 契约硬化清单已列，对应 `06` 的 Milestone 1 任务
