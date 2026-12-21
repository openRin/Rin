# 插件最佳实践与陷阱

本文汇总了 Rin 在 Cloudflare Workers Free Tier、严格无环依赖（Acyclic DAG）、生命周期与安全方面的工程约束，并列出 10 组常见反模式与正确写法对照。

## 快速自检清单

- **Workers Free Tier**：禁用 `waitUntil`，重任务入队 `TASK_QUEUE`（`max_batch_size: 1`）；只用 Workers 原生 API（`HTMLRewriter`、`CompressionStream("deflate-raw")`、`node:crypto`、`node:buffer`）。
- **生命周期**：全部注册包裹在 `ctx.onDispose(...)` 中；协作服务写在 `optional` / `ctx.inject`；订阅事件必须在 `rin.plugin.json` 的 `serverCapabilities` 声明。
- **输入与 HTML 安全**：JSON 请求体经 `validateJson` 校验；SQL 参数化（`@openrin/db`）；用户输入 HTML 经 `sanitizeRenderedHtml` 清洗、SVG 经 `sanitizeSvg` 清洗；敏感配置使用 `type: "secret"`。
- **边缘缓存与 D1 陷阱**：
  - 不修改公开 SSR 页面的公开 `POST` 接口（如 `/entries/:slug/unlock`、`/analytics/visit`）**必须**调用 `setCacheScope(c, "none")` + `skipD1Bookmark(c)`。
  - D1 将 JS 数字绑定为 `REAL`，SQL 整数除法**必须**包裹 `CAST(... AS INTEGER)`。
- **UI、样式与多语言**：
  - 管理后台（Vue 3）统一使用 `@openrin/ui` `Rin*` 原语、Pure `.less` 与全局 `var(--rin-*)`（禁止裸写 `@import "@openrin/ui/styles/*.less"` 与 Tailwind）。
  - 图标使用 `lucide-vue-next`（`:size="N"`，禁止手写 `<svg>`）；交互岛必须使用零 Vue 的 `@openrin/ui/dom`。
  - 插件词典内聚在 `src/i18n/` 并通过 `admin.addLocaleLoader(...)` 注册；主题定制评论区优先覆写 `--rin-comment-*` 并使用 `buildPaginationHref`。

## 入口导入边界矩阵

| 入口文件 | 允许导入 | 禁止导入 |
| :--- | :--- | :--- |
| `src/server.ts` | `@openrin/plugin-kernel/server`、`@openrin/db`、`@openrin/contracts`、叶子子路径 `@openrin/server/{auth,cache-scope,task-queue,errors,host-settings-sections}` | `vue`、`node:fs`、`node:child_process`、原生插件 |
| `src/ssr.tsx` | `@openrin/jsx`、`@openrin/ui/ssr`、`@openrin/theme-sdk`、`@openrin/i18n`、`@openrin/contracts/lite` | `vue`、`cloudflare:workers` |
| `src/admin.ts` | `vue`、`@openrin/plugin-kernel/admin`、`@openrin/admin-runtime`、`@openrin/admin-ui`、`@openrin/ui`、`lucide-vue-next` | `@openrin/db`、`cloudflare:workers`、裸 `@import "@openrin/ui/styles/*.less"` |
| `src/island.ts` | 零 Vue 原生 TS、`@openrin/ui/dom`、`lucide` | `vue`、`@openrin/db`、手写 `<svg>` 字符串 |
| `theme` (`src/index.ts`) | `@openrin/jsx`、`@openrin/ui/ssr`、`@openrin/theme-sdk`、`@openrin/i18n`、`@openrin/contracts/lite`、`lucide` | `vue`、`@openrin/db`、`cloudflare:workers` |

---

## 常见反模式 vs 正确写法（Bad vs Good）

### 1. 使用 `waitUntil` vs 投递 `TASK_QUEUE`

```ts
// ❌ Bad: 生产代码禁止 waitUntil，Free Tier 超出 10ms CPU 或被提前截断
ctx.on("entry:after-publish", (payload) => {
  payload.execCtx?.waitUntil(sendWebhook(payload));
});

// ✅ Good: 投递到 TASK_QUEUE 异步幂等执行
import { enqueueTask } from "@openrin/server/task-queue";

ctx.on("entry:after-publish", async (payload) => {
  if (!payload.env) return;
  await enqueueTask(payload.env as never, {
    type: "my-plugin:webhook",
    data: { entryId: payload.entryId },
  });
});
```

### 2. 字符串拼接 SQL vs `@openrin/db` 参数化查询

```ts
// ❌ Bad: 存在 SQL 注入风险
const rows = await db.prepare(`SELECT * FROM guestbook WHERE author = '${author}'`).all();

// ✅ Good: 使用 sql / prepSql 参数化绑定
import { prepSql, sql } from "@openrin/db";

const rows = await prepSql(db, sql`SELECT * FROM guestbook WHERE author = ${author}`).all();
```

### 3. 未用 `ctx.onDispose` 包裹注册 vs 完整 LIFO 清理

```ts
// ❌ Bad: 插件禁用后路由与定时任务仍然残留
apply(ctx) {
  const router = ctx.require("router");
  router.route("/v1/demo", demoRouter);
}

// ✅ Good: 交给 ctx.onDispose，禁用时按注册逆序自动注销
apply(ctx) {
  const router = ctx.require("router");
  ctx.onDispose(router.route("/v1/demo", demoRouter));
}
```

### 4. 把可选服务写进顶层强依赖 vs `ctx.inject`

```ts
// ❌ Bad: 当 mcp 插件被禁用时，当前插件也会启动失败
export default defineServerPlugin({
  id: "guestbook",
  inject: ["router", "mcp"],
  apply(ctx) { /* ... */ },
});

// ✅ Good: 将 mcp 声明为可选依赖
export default defineServerPlugin({
  id: "guestbook",
  inject: { required: ["router"], optional: ["mcp"] },
  apply(ctx) {
    ctx.inject(["mcp"], (mcpCtx) => {
      const mcp = mcpCtx.require("mcp");
      mcpCtx.onDispose(mcp.registerApiTool({ /* ... */ }));
    });
  },
});
```

### 5. 漏写 `serverCapabilities` vs 声明 AOT 能力

```json
// ❌ Bad: 订阅了 admin:settings-sections 却未在清单声明，AOT 模式下不会被激活
{
  "manifestVersion": 2,
  "id": "digest",
  "server": "./src/server.ts"
}

// ✅ Good: 显式声明事件与服务能力
{
  "manifestVersion": 2,
  "id": "digest",
  "server": "./src/server.ts",
  "serverCapabilities": {
    "events": ["admin:settings-sections"]
  }
}
```

### 6. 跳过请求体校验 vs `validateJson`

```ts
// ❌ Bad: 直接解构未校验的 JSON
app.post("/", async (c) => {
  const { author } = await c.req.json();
  // ...
});

// ✅ Good: 使用 @openrin/contracts + validateJson 中间件
app.post("/", validateJson(CreateSchema, "common.invalidInput"), async (c) => {
  const body = c.get("validatedJson") as v.InferOutput<typeof CreateSchema>;
  // ...
});
```

### 7. 直接输出未净化 HTML vs `sanitizeRenderedHtml`

```ts
// ❌ Bad: 直接将用户输入或外部 HTML 交给信任片段
live.fragment("bio", {
  trustedHtml: true,
  render: async () => userBioHtml,
});

// ✅ Good: 通过 sanitizeRenderedHtml 清洗
import { sanitizeRenderedHtml } from "@openrin/markdown/edge";

const live = new LiveEngineService({
  sanitizeHtml: (html) => sanitizeRenderedHtml(html),
});
```

### 8. 手写裸缓存头 vs `@openrin/server/cache-scope` 强类型辅助

```ts
// ❌ Bad: 变更接口未声明缓存作用域，或手写裸 X-Rin-Cache-Scope / X-Rin-Mirror-Deferred 响应头
const app = new Router<ServerEnv>();
app.post("/", (c) => {
  c.header("X-Rin-Cache-Scope", `entry:${entryId}`);
  return c.json({ ok: true });
});

// ✅ Good: 使用 @openrin/server/cache-scope 强类型中间件与辅助函数
import {
  cacheScopeMiddleware,
  resourceCacheScope,
  setCacheScope,
} from "@openrin/server/cache-scope";

const app = new Router<ServerEnv>();
app.use("*", cacheScopeMiddleware("guestbook"));
app.post("/:id", (c) => {
  setCacheScope(c, resourceCacheScope("entry", entryId), { deferStaticSync: true });
  return c.json({ ok: true });
});
```

### 9. SSR 中串行多次查询 D1 vs `ssr.extendPageBatch`

```ts
// ❌ Bad: 在多个地方各自 await db.prepare(...).all()，增加请求延迟
// ✅ Good: 通过 ssr.extendPageBatch 将查询并入核心页面的单次 D1.batch()
ctx.onDispose(
  ssr.extendPageBatch("entry", ({ db, params }) => ({
    statements: [db.prepare("SELECT ... WHERE entry_id = ?").bind(params.entryId)],
    parse(results, state) {
      state.extra = results[0]?.results ?? [];
    },
  })),
);
```

### 10. 在客户端岛屿中引入 Vue 或手写 `<svg>` vs 零框架 `@openrin/ui/dom`

```ts
// ❌ Bad: 在插件 island 中引入 Vue，或手写 <svg> 字符串
// ✅ Good: 使用 @openrin/ui/dom 的 el + lucideSvg
import { el, lucideSvg } from "@openrin/ui/dom";
import { Send } from "lucide";

const btn = el("button", { type: "submit" }, lucideSvg(Send, 14), " Send");
```
