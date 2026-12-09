# web-game（Cocos Creator 3.8 工程）

本目录预留给客户端。**Cocos 工程在 T-33 创建**，届时由编辑器生成 `assets/`、`settings/` 等结构。

注意事项：

- 本目录**不在 npm workspaces 内**：Cocos 有自己的构建管线与 `library/` 缓存，交给 npm 管理会互相干扰
- `apps/web-game` 的 `.meta` 文件**必须入库**（`.gitignore` 已放行），否则资源引用会全部失效
- `library/`、`temp/`、`local/` 为生成物，已在 `.gitignore` 排除
- 本机若无 Cocos 编辑器，视觉与可玩性验收由人类完成（`AGENTS.md` §5）
