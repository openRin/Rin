# 插件最佳实践与陷阱

本文总结了 Rin 在 Cloudflare Workers Free Tier、严格无环依赖（Acyclic DAG）、插件生命周期与安全方面的工程约束，并提供常见反模式与正确写法的对照。

## 1. 分层边界与无环依赖（Acyclic DAG）

Rin 的工作区严格遵循自顶向下的无环依赖图（`AGENTS.md`）：

1. **基础层**：`@openrin/contracts`、`@openrin/i18n`、`@openrin/markdown`、`@openrin/db`、`@openrin/ui`、`@openrin/plugin-kernel`。
2. **边缘空壳层**：`@openrin/edge-core`（仅依赖 `contracts` 与 `plugin-kernel`，不包含任何业务逻辑）。
3. **核心与 SDK 层**：`@openrin/core`、`@openrin/theme-sdk`、`@openrin/admin-runtime / @openrin/admin-ui`。
   - **主题与 SSR 插件**：只允许导入 `@openrin/theme-sdk`、`@openrin/ui`、`@openrin/i18n`、`@openrin/contracts`（或 `@openrin/contracts/lite`），**严禁**导入 `@openrin/db` 或 `cloudflare:workers`。
   - **管理后台（Admin）扩展**：仅通过 HTTP 与 `@openrin/admin-runtime / @openrin/admin-ui`、`@openrin/ui`、`@openrin/contracts`、`@openrin/plugin-kernel/admin` 通信。
4. **服务端叶子子路径导入**：在插件 `server.ts` 中，优先从叶子子路径导入工具，避免拉入整个 `@openrin/server` 根入口导致冷启动体积膨胀：
   - `@openrin/server/auth`
   - `@openrin/server/cache-scope`
   - `@openrin/server/task-queue`
   - `@openrin/server/errors`
   - `@openrin/server/host-settings-sections`
   - `@openrin/contracts/lite`（纯类型与轻量常量）

## 2. Cloudflare Free Tier 10ms CPU 预算

- **禁用 `waitUntil`**：生产代码中禁止使用 `execCtx.waitUntil(...)`。所有耗时任务（AI 摘要、Webhook、批量索引）必须通过 `@openrin/server/task-queue` 的 `enqueueTask` 投递到 `TASK_QUEUE`（`max_batch_size: 1`）。
- **合并 D1 查询**：在 SSR 页面扩展中，使用 `ssr.extendPageBatch("entry" | "entries", ...)` 将额外 SQL 查询塞进同一次 `D1.batch()` 往返，避免串行 N+1 查询。
- **仅使用 Workers 原生 API**：Worker 运行时代码（`server`、`ssr`）只允许使用 `HTMLRewriter`、`CompressionStream("deflate-raw")`、`node:crypto`（`scrypt` / `timingSafeEqual`）、`node:buffer` 等原生能力，**禁止**导入 `node:fs`、`node:child_process` 或任何原生扩展。

## 3. 生命周期与数据隔离

- **全部注册包裹在 `ctx.onDispose(...)` 中**：`router.route`、`router.lazy`、`queue.register`、`cron.register`、`resources.register`、`mcp.registerApiTool`、`ssr.addPage`、`admin.addRoute` 等返回的 `Disposer` 都必须交给 `ctx.onDispose(...)`，插件禁用时宿主会按逆序（LIFO）精确注销。
- **区分强依赖与可选依赖**：核心必需服务写在顶层 `inject: { required: ["router"] }`；协作型服务（如 `mcp`、`resources`、`queue`、`notifier`、`ssrMedia`）写在 `optional` 或在 `apply` 内使用 `ctx.inject(["mcp"], ...)`，避免目标插件禁用时连带阻塞自身启动。
- **声明 `serverCapabilities` 以支持 AOT 激活**：若插件订阅了 `admin:settings-sections` 或 `entry:after-publish` 等事件，必须在 `rin.plugin.json` 的 `serverCapabilities.events` 中列出；否则 AOT 分发器在冷启动时不会激活该插件。
- **妥善实现 `onUninstall`**：在插件清单和定义中声明 `ownedTables`，并在 `onUninstall({ db, kv })` 中补充清理外部状态（宿主会自动删除 `ownedTables`、KV 数据、配置与迁移记录）。

## 4. 安全、存储与 UI 规范

- **输入校验**：所有 JSON 请求体必须使用 `@openrin/contracts` 的 `v` 与 `@openrin/server/errors` 的 `validateJson(Schema, errorKey)` 校验，禁止直接信任 `await c.req.json()`。
- **参数化 SQL**：所有 D1 查询必须使用 `@openrin/db` 的 `sql` / `prepSql` 或 `.bind(...)`，严禁字符串拼接用户输入。
- **HTML 安全**：任何用户或编辑器产出的 HTML / SVG 在存储或渲染前必须经过 `@openrin/markdown/edge` 的 `sanitizeRenderedHtml`（基于 `HTMLRewriter`）。
- **密钥脱敏**：配置 Schema 中的敏感字段使用 `type: "secret"`（后台读回时自动脱敏为 `SECRET_MASK_SENTINEL` `"••••••••"`）；自定义设置区块使用 `createJsonSettingsSection` 的 `secretField` 保留未修改的旧密钥。
- **存储桶隔离**：静态页面加速使用 `SITE_BUCKET`（`resolveMirrorBucket`），媒体文件使用 `MEDIA_BUCKET`（`resolveR2Bucket`），两者不得混用同一域名或桶职责。
- **插件内聚 i18n**：插件自有文案应放在插件目录内的 `src/i18n/` 中，通过 `admin.addLocaleLoader(...)` 按需注册管理端词典，服务端错误码在 `src/server.ts` 注册，避免把插件文案耦合进 `@openrin/i18n` 或 `@openrin/blog-core`。
- **UI 规范与样式令牌**：管理后台（Vue 3）统一使用 `@openrin/ui` 的 `Rin*` 原语、Pure `.less` 与全局注入的 `var(--rin-*)` CSS 变量（**禁止**在插件 `.less` 或 Vue `<style lang="less">` 中直接写裸 `@import "@openrin/ui/styles/*.less"`，禁用 Tailwind），图标使用 `lucide-vue-next`（`:size="N"`，禁止手写 `<svg>`）；客户端交互岛屿（`islands`）必须使用零 Vue 的原生 TypeScript（`@openrin/ui/dom`）。主题如需微调评论区样式，优先覆写 `--rin-comment-*` CSS 变量，并使用 `@openrin/theme-sdk` 的 `buildPaginationHref` 构造分页链接。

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
