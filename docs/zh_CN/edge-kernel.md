# v3 边缘微内核（`@openrin/edge-core`）

Rin v3 将 **Cloudflare 边缘基础设施底座（`@openrin/edge-core`）** 与 **博客领域业务** 彻底剥离：

- **零业务领域耦合**：`@openrin/edge-core` 仅依赖 `@openrin/plugin-kernel` 与 `@openrin/contracts`，不包含任何 Blog、Entry、Media、Auth、Admin UI、JSX 或 Markdown 概念。
- **全员平等插件模型**：`auth`、`entries`、`media`、`renderer-jsx` 与全部 10 个功能插件（`tags`、`comments`、`search`、`moments`、`friends`、`analytics`、`analytics-insights`、`ai-summary`、`importer`、`mcp`）平等运行在同一套 `Kernel` / `PluginReconciler` / `Fiber` 生命周期之上。
- **非博客 Preset 友好**：任何独立应用（如留言板、文档站、状态页）都可直接基于 `createEdgeApp` + `createEdgeWorker` 构建。

---

## 1. Cloudflare 5 大技术驱动（`@openrin/edge-core/drivers`）

| 驱动 | 类名 | 核心能力 |
| :--- | :--- | :--- |
| **D1 驱动** | `EdgeD1Driver` | Read Replication 会话书签（`cf_d1_bookmark` / `withSession`）、隔离 `plugin_kv`、`plugin_tables` 表所有权登记与平等 `purgePlugin` 清理。 |
| **Blob 驱动** | `EdgeBlobDriver` | 统一可选 `R2Bucket` 访问（未绑定时 `available = false`，Free Tier 零报错降级）。 |
| **任务驱动** | `EdgeTasksDriver` | 绑定 Cloudflare `Queue` 时走异步队列，未绑定时自动降级为 `waitUntil` + Cron Triggers；已禁用/卸载插件的遗留队列任务自动 `ack()` 防止死信重试风暴。 |
| **资源驱动** | `EdgeAssetsDriver` | 封装 `env.ASSETS`，自动为带 Hash 静态资源附加 `immutable` 缓存头、为 HTML 附加 `no-cache`。 |
| **静动调度** | `StaticEngineService` | 默认静态化 + Tag 精准失效 + 可选 R2 增量镜像。 |

内核基础设施表（`CORE_KERNEL_TABLES`）严格收敛为 7 张通用表：`site_settings`、`d1_migrations`、`plugin_kv`、`plugin_tables`、`static_pages`、`static_tag_index`、`static_revalidation_queue`。

---

## 2. Tag-Based Static Engine（`@openrin/edge-core/static`）

- **读路径 0 SQL**：PoP 边缘缓存命中时通过 `Promise.all([cache.match(pageKey), cache.match(epochKey)])` 直接返回，不触碰 D1。
- **D1 反向索引（`0007_edge_static_engine.sql`）**：
  - `static_pages`：记录每个静态路径的 `etag`、`tags_hash`、`render_epoch` 与 `r2_key`。
  - `static_tag_index`：维护 `tag <-> path` 反向索引，渲染期间可通过 `ctx.depend(tag)` 自动捕获依赖。
  - `static_revalidation_queue`：以 `path` 为主键天然合并写风暴（`ON CONFLICT(path) DO UPDATE SET target_epoch = MAX(...)`）。
- **并发与防风暴保障**：
  - **ETag 相等跳过**：重渲后内容指纹未变时跳过 R2 写入与 CDN Purge。
  - **版本围栏（Version Fencing）**：重渲期间若有新写入推高 `target_epoch`，自动重新排队。
  - **全局标签熔断**：当单个 Tag 关联路径超过阈值（默认 `200`）时，直接递增全局 `epoch` 使 PoP 瞬间失效并后台分片回填 R2。

---

## 3. 双模 `<cf-live>` 协议（`@openrin/edge-core/live`）

用于静态外壳页面中的高频变化或强交互局部，由内核在 `GET /_live/boot.js` 提供的 ~1KB 零依赖引导器统一调度：

- **触发时机（`trigger`）**：`load`（首屏立拉）、`visible`（`IntersectionObserver` 进视口）、`idle`（`requestIdleCallback`）、`interaction`（首次交互）。
- **Mode A — Server Fragment（零前端业务 JS）**：
  - 引导器在 **16ms 微批窗口** 内合并请求至 `POST /_live/batch`（私有态 `private, no-store`）或 `GET /_live/f?b=<base64url>`（当所有片段均声明 `cacheable: true` 时返回 `public, s-maxage=<minMaxAge>`）。
  - 所有片段输出均强制经过 `sanitizeHtml` 净化（除非显式标记 `trustedHtml: true`）；插件禁用后优雅返回 `status: "disabled"`。
- **Mode B — Client Island**：仅对需要复杂浏览器交互的区块按需动态加载 ES 模块（`island="<plugin>/<entry>"`），提交后可调用 `window.__cfLive.refresh(name)` 刷新同页 Mode A 片段。

---

## 4. 声明式后台资源（`@openrin/edge-core/resources`）

插件无需编写 Vue 页面与重复 CRUD 路由，只需调用 `resources.register(pluginId, spec)`（支持 `"d1-table"` 或 `"adapter"`）：

- 自动暴露 `GET /api/v1/admin/resources/manifest`、列表查询（分页/搜索/筛选/排序）、新建、编辑、删除与行级/批量自定义动作（`actions/:actionId` + 自动 `invalidateTags`）。
- 强制校验 `isTableOwnedBy(pluginId, table)`、敏感核心表黑名单、静态列/筛选/表单白名单以及 100% `?` 参数绑定。
- 管理后台通过通用 `ResourcePage.vue`（`/resources/:pluginId/:resourceId`）自动渲染列表、筛选栏与表单弹窗；插件禁用时自动从侧边栏移除并跳转回 `/`。

---

## 5. 独立非博客 Worker 示例

```ts
import { definePlugin } from "@openrin/plugin-kernel";
import { createEdgeApp, createEdgeWorker } from "@openrin/edge-core/worker";

const guestbook = definePlugin({
  id: "guestbook",
  inject: ["db", "static", "live"],
  apply(ctx) {
    const db = ctx.require("db");
    const staticEngine = ctx.require("static");
    const live = ctx.require("live");

    ctx.onDispose(
      staticEngine.page({
        pluginId: "guestbook",
        path: "/guestbook",
        tags: () => ["gb:list"],
        render: async () => `<h1>Guestbook</h1><cf-live name="gb:count"></cf-live>`,
      }),
    );

    ctx.onDispose(
      live.fragment("gb:count", {
        cacheable: true,
        maxAge: 10,
        render: async () => `<span>${(await db.scalar("SELECT COUNT(*) FROM gb_notes")) ?? 0}</span>`,
      }),
    );
  },
});

export default createEdgeWorker(
  createEdgeApp({ plugins: [{ id: "guestbook", load: () => guestbook }] }),
);
```
