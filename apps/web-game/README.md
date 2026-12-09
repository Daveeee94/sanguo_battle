# web-game（Cocos Creator 3.8.8 工程）

客户端。**这是真实的 Creator 工程目录**，可以直接用 Dashboard / Creator 打开。

## 目录

```
apps/web-game/
├── assets/
│   ├── scenes/Boot.scene          唯一场景：Canvas + Camera + Bootstrap 组件
│   └── scripts/
│       ├── flow/page-stack.ts     页面栈（引擎无关，可单测）
│       ├── flow/flow-controller.ts 页面栈 + 输入的焊点（引擎无关）
│       ├── input/input-manager.ts  三动作 + 优先级派发（引擎无关）
│       ├── input/input-adapter.ts  ESC / 原生返回 → InputAction（唯一 import cc 的输入文件）
│       ├── ports/http.ts           拆信封 · 代际头 · traceId · 按规则重试（引擎无关）
│       ├── ports/session.ts        游客会话 + deviceId 持久化（引擎无关）
│       ├── ports/api.ts            业务接口：bootstrap / 武将 / 编队 / 招募 / 战斗四接口
│       ├── battle/battle-session.ts 战斗状态机：双击锁 · 版本号 · 等结算 · 事件去重（引擎无关）
│       ├── view/ui-kit.ts          代码搭 UI 的最小工具（面板 / 进度条 / 按钮）
│       ├── view/screens.ts         Boot / 主城 / 图鉴
│       ├── view/battle-screen.ts   战斗页：三栏布局 + 指令条 + 结算面板
│       └── boot/bootstrap.ts       挂载点，把上面几层接起来
├── settings/v2/                    Creator 工程配置（入库）
├── package.json                    工程标识（uuid + creator.version）
├── tsconfig.json                   **不 extends temp/**，见下
└── test/                           flow / ports / battle-session 单测（**故意放在 assets 之外**）
```

## 四条不能破的规矩

1. **`assets/` 下只能有会被编进游戏的文件。**
   Creator 会把 `assets/` 里所有 `.ts` 打进产物，`.test.ts` 一旦放进去，
   Web 构建会因为 `import 'vitest'` 直接失败。所以测试放在 `test/`。

2. **`.meta` 必须入库。**
   `.meta` 里的 uuid 是资源引用的唯一标识。`Boot.scene` 是靠
   `bootstrap.ts.meta` 里那个 uuid 找到组件的——meta 不入库，场景里的脚本引用就全断。
   `.gitignore` 已放行 `assets/**/*.meta`，**不要**去忽略它。

3. **场景里引用脚本用压缩 uuid。** 场景 `__type__` 写的是 23 字符的压缩 uuid
   （保留前 5 个 hex，其余每 3 个 hex 折成 2 个 base64 字符），不是 `.meta` 里那串带连字符的。
   写错的表现是组件报 `Missing class`。正确值可从首次编译的
   `cclegacy._RF.push({}, "<压缩uuid>", ...)` 里拿到。

4. **生成物不入库**：`library/`、`temp/`、`local/`、`profiles/`、`build/`。
   这些都可以由编辑器重建，入库只会制造无意义的合并冲突。

## tsconfig 为什么不再 extends temp/

`temp/tsconfig.cocos.json` 是**打开编辑器时才生成**的，且内含本机绝对路径。
一旦 `extends` 它，在没开过编辑器的环境里 vite 的 tsconfck 会抛 `Cannot find module`，
整套单测连收集都过不去。现在 compilerOptions 平铺在工程里，`types` 仍指向
`temp/declarations/*`：开了编辑器 IDE 提示照旧，没开也不报错。

`npm run typecheck:client`（仓库根目录）用这份 tsconfig 做 `strict` 全量检查，
**需要编辑器至少打开过一次**以生成 `temp/declarations`，否则会报找不到类型定义。

## 本目录不在 npm workspaces 内

根 `package.json` 的 workspaces 是 `["packages/*", "apps/game-api", "apps/assistant-api", "tools/*"]`，
**故意不含 `apps/web-game`**：Cocos 有自己的资源管线与 `library/` 缓存，
交给 npm 提升依赖会互相干扰。因此这里的 `package.json` 只是工程标识，不参与依赖安装。

## 怎么验证（必须人类在编辑器里做）

1. Dashboard →「添加本地版本」指向 `D:\Cocos\Creator\3.8.8`（若尚未添加）
2. Dashboard →「项目」→「导入」→ 选本目录 `apps/web-game`
3. 打开后双击 `assets/scenes/Boot.scene`
4. **先起服务端**：仓库根目录 `npm run dev:api`（不带它预览只有 `NETWORK` 错误）
5. 点预览（浏览器）：

| 步骤 | 预期 |
| :--- | :--- |
| 首屏 | 「三国陷阵」+「进入主城」 |
| 主城 | 顶部「已连接 · 玩家 主公 Lv.1 · cfg-…」；新号显示「尚无武将：先整军」 |
| 点「整军（十连招募）」 | 抽到凑够 6 人并自动上阵，状态变成「已上阵 6 人 · 可出征」 |
| 点「出征」 | 进入战斗页：左我军 6 张卡 / 中战报 / 右敌军 6 张卡，底部指令条 |
| 出招 | 每次出招后敌方回合由服务端自动走完，战报持续刷新 |
| 打到一方全灭 | 出现结算面板（大捷/败退 + 星级 + 首通掉落 + 返回主城） |
| 在主城按 `Esc` | **不应有任何反应**（栈底不可弹，Console 打印 `at-root`） |

> 演示模式（ADR-033）下服务端会把新号资源补到下限，所以「整军」不会因为招贤令不够而卡住。
> 上线前必须设 `NODE_ENV=production`，否则玩家会拿到免费资源。
