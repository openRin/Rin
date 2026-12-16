# 安装与管理插件（`RIN_PLUGINS`）

Rin 的插件与主题在 `bun run build` 时**静态打包进 Worker 与静态资源**，没有运行时下载开销。你可以在后台可视化安装，也可以直接写环境变量。

> [!NOTE]
> 不配置任何社区插件时，Rin 不会发起任何网络请求，也没有额外体积开销。

---

## 安装插件的两种方式

### 方式一：后台一键管理（GitHub App）

1. 打开 **后台 → 功能模块**，点 **创建 GitHub App** 并授权安装到你的 Rin 仓库。
2. 在插件列表填入目标仓库（例如 `openRin/theme-shiue#main`）。
3. 点击 **立即部署**，后台会自动更新变量并触发 GitHub Actions 重新部署。

### 方式二：手动配置 `RIN_PLUGINS`

支持换行、逗号或空格分隔，`#` 开头为注释：

```env
RIN_PLUGINS="
  openRin/theme-shiue#main
  https://github.com/owner/rin-plugin-guestbook@v1.0.0
  https://github.com/owner/monorepo/tree/main/packages/my-plugin
"
```

本地调试直接指向相对目录即可：

```bash
RIN_PLUGINS="local:./my-plugin" bun run build
```

> [!TIP]
> 需要拉取私有仓库时，在构建环境提供 `GITHUB_TOKEN` 即可。

---

## 自己写一个插件或主题？

Rin 使用 `@openrin/plugin-kernel` 与 `@openrin/edge-core`，插件按运行环境拆分入口（`server` / `ssr` / `admin`），支持依赖注入与一键数据清理：

- [插件架构与清单（`rin-plugin.json`）](../plugins/overview.md) — 清单规范、分片入口与生命周期清理
- [主题开发指南](../plugins/theme-development.md) — `defineTheme`、`Layout` 组件与样式规范
- [功能插件开发指南](../plugins/module-development.md) — `defineServerPlugin`、`defineSsrPlugin`、MCP 工具与 D1 迁移
- [管理后台扩展](../plugins/admin-extensions.md) — 声明式 CRUD 资源与自定义 Vue 扩展
- [调试、测试与发布](../plugins/testing-and-publishing.md) — `local:` 联调与测试清单

### 快速起手模板

```bash
bun add -D @openrin/plugin-kernel @openrin/contracts @openrin/theme-sdk
```

**1. 清单 `rin-plugin.json`**

```json
{
  "manifestVersion": 2,
  "id": "hello-plugin",
  "kind": "plugin",
  "name": "Hello Plugin",
  "version": "1.0.0",
  "server": "./src/server.ts"
}
```

**2. 服务端入口 `src/server.ts`**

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
