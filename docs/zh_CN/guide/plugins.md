# 安装与管理插件

Rin 的插件和主题会在 `bun run build` 时静态打包进项目，运行时不需要额外下载。如果你没有配置任何社区插件，Rin 不会发起额外的网络请求，也不会增加产物体积。

## 安装方式

### 在管理后台管理（GitHub App）

1. 打开 **管理后台 → 功能模块**，点击 **创建 GitHub App** 并授权安装到你的 Rin 仓库。
2. 在插件列表中填入仓库地址，例如 `openRin/theme-shiue#main`。
3. 点击 **立即部署**，后台会自动更新环境变量并触发 GitHub Actions 重新构建部署。

### 手动配置 `RIN_PLUGINS`

你也可以在构建环境变量中配置 `RIN_PLUGINS`，支持换行、逗号或空格分隔，`#` 开头为注释：

```env
RIN_PLUGINS="
  openRin/theme-shiue#main
  https://github.com/owner/rin-plugin-guestbook@v1.0.0
  https://github.com/owner/monorepo/tree/main/packages/my-plugin
"
```

如果需要拉取私有仓库，在构建环境中提供 `GITHUB_TOKEN` 即可。本地开发调试时，可以直接指向本地相对目录：

```bash
RIN_PLUGINS="local:./my-plugin" bun run build
```

### 裁剪内置插件（`RIN_BUILTIN_PLUGINS`）

全部 15 个内置插件存放在 `plugins/*` 中。默认构建会打包全部内置插件；如果你希望在构建期按需裁剪（例如只保留核心文章与媒体能力），可以显式设置 `RIN_BUILTIN_PLUGINS`：

```bash
RIN_BUILTIN_PLUGINS="auth,entries,media,renderer-jsx,themes" bun run build
```

## 开发插件或主题

如果你想编写自己的插件或主题，可以继续阅读以下文档：

- [插件架构与清单（`rin-plugin.json`）](../plugins/overview.md)：清单格式、入口划分以及禁用和彻底清理机制。
- [主题开发指南](../plugins/theme-development.md)：主题目录结构、页面组件、插槽和样式规范。
- [功能插件开发指南](../plugins/module-development.md)：服务端路由、KV 存储、MCP 工具和数据库迁移。
- [管理后台扩展](../plugins/admin-extensions.md)：声明式 CRUD 资源和自定义 Vue 扩展。
- [本地调试、测试与发布](../plugins/testing-and-publishing.md)：使用 `local:` 联调与单元测试示例。

### 最小插件示例

```bash
bun add -D @openrin/plugin-kernel @openrin/contracts @openrin/theme-sdk
```

清单文件 `rin-plugin.json`：

```json
{
  "manifestVersion": 2,
  "id": "hello-plugin",
  "kind": "plugin",
  "name": "Hello Plugin",
  "version": "1.0.0",
  "entries": {
    "server": "./src/server.ts"
  }
}
```

服务端入口 `src/server.ts`：

```ts
import { Router } from "@openrin/contracts/router";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";

export default defineServerPlugin({
  id: "hello-plugin",
  inject: ["router"],
  apply(ctx) {
    const router = ctx.require("router");
    const app = new Router();
    app.get("/ping", (c) => c.json({ ok: true }));
    ctx.onDispose(router.route("/v1/plugins/hello-plugin", app));
  },
});
```
