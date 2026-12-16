# 边缘微内核（`@openrin/edge-core`）

`@openrin/edge-core` 是 Rin 的底层基础设施底座——**只管 Cloudflare 运行时能力，不管任何博客业务。**

`auth`、`entries`、`media`、`renderer-jsx` 与全部 10 个功能插件都运行在这套底座之上；你也可以直接用它搭建留言板、文档站或状态页。

---

## 5 大核心驱动（`@openrin/edge-core/drivers`）

| 驱动 | 负责什么 | 无额外绑定时怎么办 |
| :--- | :--- | :--- |
| **`EdgeD1Driver`** | 读写会话书签、`plugin_kv`、`plugin_tables` 表归属与一键 `purgePlugin` | D1 必选（Free Tier 可用） |
| **`EdgeBlobDriver`** | 统一 R2 对象读写 | 未绑定时 `available = false`，安全跳过 |
| **`EdgeTasksDriver`** | 后台异步任务与 Cron 调度，自动 `ack()` 已禁用插件的旧任务 | 无 Queue 时自动降级为 `waitUntil` |
| **`EdgeAssetsDriver`** | 封装 `env.ASSETS`，自动加 `immutable` / `no-cache` 头 | 无 `ASSETS` 时返回 `404` |
| **`StaticEngineService`** | 默认静态缓存 + 按 Tag 精准失效 + 可选 R2 增量镜像 | 无 R2 时走全局 `epoch` 秒级失效 |

> [!NOTE]
> 内核自身只保留 7 张通用表：`site_settings`、`d1_migrations`、`plugin_kv`、`plugin_tables`、`static_pages`、`static_tag_index`、`static_revalidation_queue`。

---

## 静动分离：Static Engine + 双模 `<cf-live>`

- **Static Engine（`@openrin/edge-core/static`）**
  - **读路径 0 SQL**：命中 PoP 边缘缓存直接返回，不查 D1。
  - **写路径不风暴**：写入只标脏关联 Tag，同一路径的多次写入自动合并；重渲后内容 ETag 没变就跳过 R2 写入；影响超过 200 页时直接递增全局 `epoch`。
- **双模 `<cf-live>`（`@openrin/edge-core/live`）**
  - 页面只需引入约 1KB 的 `/_live/boot.js`，支持 `load`、`visible`、`idle`、`interaction` 四种触发时机。
  - **Mode A（零前端 JS 片段）**：16ms 微批合并到 `/_live/batch` 或可缓存的 `/_live/f`，服务端自动做 HTML 安全消毒。
  - **Mode B（按需 Island）**：只有复杂交互才动态加载 `island="<plugin>/<entry>"`，提交后可调用 `window.__cfLive.refresh(name)` 刷新同页片段。

---

## 声明式后台：`resources.register`

不想为每个插件手写 Vue 列表页和 CRUD 接口？在服务端调用 `resources.register(pluginId, spec)` 就够了：

- 自动生成 `/api/v1/admin/resources/*` 分页查询、筛选、创建、编辑、删除与批量动作接口。
- 后台自动通过通用 `ResourcePage.vue` 渲染页面并挂载侧边栏，禁用插件时自动移除。
- 强制校验表归属（只能操作自己注册的表）与字段白名单，杜绝越权与 SQL 注入。

---

## 30 行搭建一个独立应用（非博客示例）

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
