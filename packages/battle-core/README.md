# @sanguo/battle-core

战斗规则与结算。**这个包是全项目唯一不能妥协的地方。**

## 三条不可违反的约束

| 约束 | 为什么 |
| :--- | :--- |
| **零引擎**：禁止 `import 'cc'` | 客户端用 Cocos，服务端用 Node。核心一旦依赖引擎，就只能在一端跑，前后端同构立刻破产，1 万场对拍也无从谈起（`docs/00` HR-02） |
| **零 IO**：禁止 `fs` / `http` / 数据库客户端 / `process` | 核心必须能在浏览器里跑。任何 IO 都意味着它需要宿主环境 |
| **零不确定性**：禁止 `Date.now()` / `new Date()` / `Math.random()` / `performance.now()` | 两端复算要逐位一致。时间与随机必须由调用方显式传入（种子 + 游标），核心自己决定随机就不是确定性系统了 |

## 守卫怎么跑

```bash
npm run lint:boundary                    # 检查本包 src
node tools/scripts/check-boundary.mjs <dir>   # 检查任意目录
```

扫描规则在 `tools/scripts/check-boundary.mjs`，检查两类：

1. **import / require 目标**：`cc`、`node:*`、Node 内置模块、`@nestjs/*`、`@prisma/*`、`@sanguo/game-api` 等
2. **危险全局**：`Date.now(`、`new Date()`、`Math.random(`、`window`、`document`、`process.`、`localStorage`

注释与字符串字面量会先被剥离，所以注释里写「这里不能用 Date.now」不会误报。

## 依赖方向

```
apps/game-api ──→ packages/battle-core ──→ packages/contracts
apps/web-game ──→ packages/battle-core
```

**单向**。`battle-core` 不得反向依赖任何 app（守卫会拦），`package.json` 的 `dependencies` 必须保持为空。

## 当前状态

T-06 只建立守卫与空包。规则常量（`rules/`）、引擎（`engine/`）、公式（`formula/`）、
AI（`ai/`）、确定性 RNG（`rng/`）、回放（`replay/`）按 `docs/06` 的 T-20~T-27 逐步落地。

**T-20 起的战斗实现依赖 D01–D03 规则签字**，未签字前只能写结构，数值断言标 `PENDING(D0x)`。
