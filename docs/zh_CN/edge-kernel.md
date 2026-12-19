# 边缘内核

> [!NOTE]
> 本页主要面向插件与底层应用开发者；如需查看完整 25 个通用包与 CLI 文档，请前往 [SDK 与架构总览](/sdk/overview)。

`@openrin/edge-core` 是 Rin 的底层运行时底座，只处理 Cloudflare 平台相关的基础能力，不包含任何博客业务。它与其余基础包一同由 [`openRin/sdk`](https://github.com/openRin/sdk) 发布至 npm，并在应用仓库中以精确锁定版本引入。

Rin 内置的认证、文章、媒体库、渲染器以及所有功能插件都运行在这套底座上。你也可以单独引入它来搭建留言板、文档站或状态页等边缘应用。

## 核心能力

`@openrin/edge-core` 把常见的 Cloudflare 能力整理成了几个统一的接口：

- **数据库与插件数据隔离**（`@openrin/edge-core/drivers`）：封装 D1 查询、读写书签、按插件隔离的 KV 存储以及表归属登记，彻底清理插件时可以连带删掉它的表、KV 和迁移记录。
- **局部实时片段**（`@openrin/edge-core/live`）：在静态 HTML 中插入 `<cf-live>` 标签，按页面加载、进入视口、空闲或用户交互等时机，向服务端请求局部 HTML 片段或按需加载交互脚本；SSR 插件可通过 `ssr.addLiveFragment(...)` 直接注册片段。
- **声明式后台管理**（`@openrin/edge-core/resources`）：在服务端调用 `resources.register(pluginId, spec)` 描述数据表、字段、筛选器和操作，管理后台（`AdminShell`）会自动在侧边栏发现并生成对应的列表页、表单和 `/api/v1/admin/resources/*` 接口，不用手写重复的 Vue 页面。
- **通用 SSR 壳能力**（`SsrPluginDefinition`）：支持 `priority` 路由优先级、`mode` 语义模式、`slots` 声明、`prepare` 增强器钩子，以及通过 `rawResponse` 直接返回 SVG/XML/JSON 等非 HTML 边缘缓存响应（例如 `/badge/:slug.svg`）。

## 同一底座驱动多款产品

`@openrin/web-host`、`@openrin/admin-app` 与 `@openrin/server` 均为零业务空壳：博客的 `/v1/entries` 接口、首页 `/`、归档 `/archive`、文章详情页与 `site:stats` 实时片段已全部下沉到 `plugins/entries` 中。因此同一套 `@openrin/edge-core` 底座可直接驱动完全不同的边缘应用：

- **[`openRin/Rin`](https://github.com/openRin/Rin)**：默认打包 **23 个内置插件**（9 个 `openRin/sdk` 平台核心插件 + 14 个内置博客插件）与 `classic` 主题，构建出完整的边缘博客平台。
- **[`openRin/stats`](https://github.com/openRin/stats)**：复用完全相同的内核、CLI 与平台插件，挂载 `monitors`、`incidents`、`status-page` 与 `theme-status`，构建出独立的边缘可用性监控与公开状态页平台。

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
