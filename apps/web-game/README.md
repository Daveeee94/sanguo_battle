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
│       ├── view/ui-kit.ts          代码搭 UI 的最小工具
│       ├── view/screens.ts         Boot / 主城 / 图鉴 三页装配
│       └── boot/bootstrap.ts       挂载点，把上面几层接起来
├── settings/v2/                    Creator 工程配置（入库）
├── package.json                    工程标识（uuid + creator.version）
├── tsconfig.json                   继承 temp/tsconfig.cocos.json（由编辑器生成）
└── test/flow.test.ts               页面栈与输入的单测（**故意放在 assets 之外**）
```

## 三条不能破的规矩

1. **`assets/` 下只能有会被编进游戏的文件。**
   Creator 会把 `assets/` 里所有 `.ts` 打进产物，`.test.ts` 一旦放进去，
   Web 构建会因为 `import 'vitest'` 直接失败。所以测试放在 `test/`。

2. **`.meta` 必须入库。**
   `.meta` 里的 uuid 是资源引用的唯一标识。`Boot.scene` 是靠
   `bootstrap.ts.meta` 里那个 uuid 找到组件的——meta 不入库，场景里的脚本引用就全断。
   `.gitignore` 已放行 `assets/**/*.meta`，**不要**去忽略它。

3. **生成物不入库**：`library/`、`temp/`、`local/`、`profiles/`、`build/`。
   这些都可以由编辑器重建，入库只会制造无意义的合并冲突。

## 本目录不在 npm workspaces 内

根 `package.json` 的 workspaces 是 `["packages/*", "apps/game-api", "apps/assistant-api", "tools/*"]`，
**故意不含 `apps/web-game`**：Cocos 有自己的资源管线与 `library/` 缓存，
交给 npm 提升依赖会互相干扰。因此这里的 `package.json` 只是工程标识，不参与依赖安装。

## 怎么验证（必须人类在编辑器里做）

1. Dashboard →「添加本地版本」指向 `D:\Cocos\Creator\3.8.8`（若尚未添加）
2. Dashboard →「项目」→「导入」→ 选本目录 `apps/web-game`
3. 打开后双击 `assets/scenes/Boot.scene`
4. 点预览（浏览器）：
   - 看到「三国陷阵」标题 + 「进入主城」按钮
   - 点按钮 → 主城
   - 点「图鉴（试跳转）」→ 图鉴页
   - 按 `Esc` 或点「返回主城」→ 回主城
   - 在主城按 `Esc` → **不应有任何反应**（栈底不可弹，Console 会打印被拒原因）
