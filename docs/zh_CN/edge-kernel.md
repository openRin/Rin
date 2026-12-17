# 边缘内核

`@openrin/edge-core` 是 Rin 的底层运行时底座，只处理 Cloudflare 平台相关的基础能力，不包含任何博客业务。它与其余 8 个基础包一同由 [`openRin/sdk`](https://github.com/openRin/sdk) 发布至 npm，并在应用仓库中以精确锁定版本引入。

Rin 内置的认证、文章、媒体库、渲染器以及所有功能插件都运行在这套底座上。你也可以单独引入它来搭建留言板、文档站或状态页等小型应用。

## 核心能力

`@openrin/edge-core` 把常见的 Cloudflare 能力整理成了几个统一的接口：

- 数据库与插件数据隔离（`@openrin/edge-core/drivers`）：封装 D1 查询、读写书签、按插件隔离的 KV 存储以及表归属登记，彻底清理插件时可以连带删掉它的表、KV 和迁移记录。
- 局部实时片段（`@openrin/edge-core/live`）：在静态 HTML 中插入 `<cf-live>` 标签，按页面加载、进入视口、空闲或用户交互等时机，向服务端请求局部 HTML 片段或按需加载交互脚本；SSR 插件可通过 `ssr.addLiveFragment(...)` 直接注册片段。
- 声明式后台管理（`@openrin/edge-core/resources`）：在服务端调用 `resources.register(pluginId, spec)` 描述数据表、字段、筛选器和操作，管理后台（`AdminShell`）会自动在侧边栏发现并生成对应的列表页、表单和 `/api/v1/admin/resources/*` 接口，不用手写重复的 Vue 页面。
- 通用 SSR 壳能力（`SsrPluginDefinition`）：支持 `priority` 路由优先级、`mode` 语义模式、`slots` 声明、`prepare` 增强器钩子，以及通过 `rawResponse` 直接返回 SVG/XML/JSON 等非 HTML 边缘缓存响应（例如 `/badge/:slug.svg`）。

## 双形态构建验证（`RIN_PROFILE`）

`apps/web`、`apps/admin` 与 `@openrin/server` 均为零业务空壳：博客的 `/v1/entries` 接口、首页 `/`、归档 `/archive`、文章详情页与 `site:stats` 实时片段已全部下沉到 `plugins/entries` 中。

构建时可通过 `RIN_PROFILE` 在同一套内核上切换完全不同的产品形态：

- `RIN_PROFILE=blog`（默认）：打包 20 个博客内置插件。
- `RIN_PROFILE=status`：打包 **Edge Status & Alert Desk**（仅保留 `admin-console`、`auth`、`modules`、`renderer-jsx`、`themes`、`theme-status`、`notifications`、`mcp` 与 `monitors`、`incidents`、`status-page`，零博客插件，且自动排除 `theme-classic`）。

## 实时片段示例

下面演示如何通过 `@openrin/edge-core/live` 和 `@openrin/plugin-kernel` 注册一个实时计数的 `<cf-live>` 片段：

```ts
import { definePlugin } from "@openrin/plugin-kernel";

const guestbook = definePlugin({
  id: "guestbook",
  inject: ["db", "live"],
  apply(ctx) {
    const db = ctx.require("db");
    const live = ctx.require("live");

    ctx.onDispose(
      live.fragment("gb:count", {
        cacheable: true,
        maxAge: 10,
        render: async () => `<span>${(await db.scalar("SELECT COUNT(*) FROM gb_notes")) ?? 0}</span>`,
      }),
    );
  },
});
```
