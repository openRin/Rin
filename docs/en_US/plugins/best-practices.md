# Best Practices & Pitfalls

Engineering guardrails for Cloudflare Workers Free Tier, Rin's acyclic DAG, plugin lifecycle, and security—followed by 10 `Bad vs Good` patterns.

## Quick Checklist

- **Workers Free Tier**: Never use `waitUntil`—enqueue heavy work onto `TASK_QUEUE` (`max_batch_size: 1`). Use Workers-native APIs only (`HTMLRewriter`, `CompressionStream("deflate-raw")`, `node:crypto`, `node:buffer`).
- **Lifecycle**: Wrap every registration in `ctx.onDispose(...)`. Keep collaborating services in `optional` / `ctx.inject`. Declare subscribed events under `serverCapabilities` in `rin.plugin.json`.
- **Input & HTML safety**: Validate JSON bodies with `validateJson`, parameterize SQL via `@openrin/db`, sanitize user/editor HTML with `sanitizeRenderedHtml` and SVGs with `sanitizeSvg`, and use `type: "secret"` for credentials.
- **Edge cache & D1 pitfalls**:
  - Public `POST` mutations that do not alter public SSR pages (e.g. `/entries/:slug/unlock`, `/analytics/visit`) **must** call `setCacheScope(c, "none")` + `skipD1Bookmark(c)`.
  - D1 binds JS numbers as `REAL`—always wrap SQL integer division in `CAST(... AS INTEGER)`.
- **UI, styling & i18n**:
  - Build Admin views (Vue 3) with `@openrin/ui` `Rin*` primitives, pure `.less`, and global `var(--rin-*)` tokens (never bare `@import "@openrin/ui/styles/*.less"` or Tailwind).
  - Use `lucide-vue-next` (`:size="N"`, no hand-written `<svg>`). Keep islands zero-Vue with `@openrin/ui/dom`.
  - Store translations in `src/i18n/` and register via `admin.addLocaleLoader(...)`; theme comments via `--rin-comment-*` and build pagination links with `buildPaginationHref`.

## Entrypoint Import Boundary Matrix

| Entrypoint | Allowed Imports | Forbidden |
| :--- | :--- | :--- |
| `src/server.ts` | `@openrin/plugin-kernel/server`, `@openrin/db`, `@openrin/contracts`, leaf subpaths `@openrin/server/{auth,cache-scope,task-queue,errors,host-settings-sections}` | `vue`, `node:fs`, `node:child_process`, native addons |
| `src/ssr.tsx` | `@openrin/jsx`, `@openrin/ui/ssr`, `@openrin/theme-sdk`, `@openrin/i18n`, `@openrin/contracts/lite` | `vue`, `cloudflare:workers` |
| `src/admin.ts` | `vue`, `@openrin/plugin-kernel/admin`, `@openrin/admin-runtime`, `@openrin/admin-ui`, `@openrin/ui`, `lucide-vue-next` | `@openrin/db`, `cloudflare:workers`, bare `@import "@openrin/ui/styles/*.less"` |
| `src/island.ts` | Zero-Vue TS, `@openrin/ui/dom`, `lucide` | `vue`, `@openrin/db`, raw `<svg>` strings |
| `theme` (`src/index.ts`) | `@openrin/jsx`, `@openrin/ui/ssr`, `@openrin/theme-sdk`, `@openrin/i18n`, `@openrin/contracts/lite`, `lucide` | `vue`, `@openrin/db`, `cloudflare:workers` |

---

## Common Anti-Patterns vs Recommended Patterns (Bad vs Good)

### 1. Using `waitUntil` vs Enqueueing to `TASK_QUEUE`

```ts
// ❌ Bad: waitUntil is banned in production and risks hitting the 10ms CPU cap
ctx.on("entry:after-publish", (payload) => {
  payload.execCtx?.waitUntil(sendWebhook(payload));
});

// ✅ Good: enqueue an idempotent task onto TASK_QUEUE
import { enqueueTask } from "@openrin/server/task-queue";

ctx.on("entry:after-publish", async (payload) => {
  if (!payload.env) return;
  await enqueueTask(payload.env as never, {
    type: "my-plugin:webhook",
    data: { entryId: payload.entryId },
  });
});
```

### 2. String-Interpolated SQL vs `@openrin/db` Parameterized Queries

```ts
// ❌ Bad: SQL injection vulnerability
const rows = await db.prepare(`SELECT * FROM guestbook WHERE author = '${author}'`).all();

// ✅ Good: bind parameters via sql / prepSql
import { prepSql, sql } from "@openrin/db";

const rows = await prepSql(db, sql`SELECT * FROM guestbook WHERE author = ${author}`).all();
```

### 3. Missing `ctx.onDispose` vs Clean LIFO Teardown

```ts
// ❌ Bad: routes and timers leak when the plugin is disabled
apply(ctx) {
  const router = ctx.require("router");
  router.route("/v1/demo", demoRouter);
}

// ✅ Good: register every disposer with ctx.onDispose
apply(ctx) {
  const router = ctx.require("router");
  ctx.onDispose(router.route("/v1/demo", demoRouter));
}
```

### 4. Required Optional Service vs `ctx.inject`

```ts
// ❌ Bad: plugin fails to boot if mcp is disabled
export default defineServerPlugin({
  id: "guestbook",
  inject: ["router", "mcp"],
  apply(ctx) { /* ... */ },
});

// ✅ Good: declare mcp as optional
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

### 5. Omitting `serverCapabilities` vs Declaring AOT Capabilities

```json
// ❌ Bad: subscribes to admin:settings-sections without declaring it for AOT activation
{
  "manifestVersion": 2,
  "id": "digest",
  "server": "./src/server.ts"
}

// ✅ Good: declare subscribed events and services explicitly
{
  "manifestVersion": 2,
  "id": "digest",
  "server": "./src/server.ts",
  "serverCapabilities": {
    "events": ["admin:settings-sections"]
  }
}
```

### 6. Unvalidated JSON vs `validateJson`

```ts
// ❌ Bad: trusting raw request JSON
app.post("/", async (c) => {
  const { author } = await c.req.json();
  // ...
});

// ✅ Good: validate with @openrin/contracts + validateJson
app.post("/", validateJson(CreateSchema, "common.invalidInput"), async (c) => {
  const body = c.get("validatedJson") as v.InferOutput<typeof CreateSchema>;
  // ...
});
```

### 7. Raw Unsanitized HTML vs `sanitizeRenderedHtml`

```ts
// ❌ Bad: returning untrusted HTML directly
live.fragment("bio", {
  trustedHtml: true,
  render: async () => userBioHtml,
});

// ✅ Good: sanitize with sanitizeRenderedHtml
import { sanitizeRenderedHtml } from "@openrin/markdown/edge";

const live = new LiveEngineService({
  sanitizeHtml: (html) => sanitizeRenderedHtml(html),
});
```

### 8. Raw Cache Headers vs `@openrin/server/cache-scope`

```ts
// ❌ Bad: hardcoding raw X-Rin-Cache-Scope / X-Rin-Mirror-Deferred headers
const app = new Router<ServerEnv>();
app.post("/", (c) => {
  c.header("X-Rin-Cache-Scope", `entry:${entryId}`);
  return c.json({ ok: true });
});

// ✅ Good: use typed helpers from @openrin/server/cache-scope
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

### 9. Serial D1 Queries in SSR vs `ssr.extendPageBatch`

```ts
// ❌ Bad: multiple serial await db.prepare(...).all() calls inside SSR
// ✅ Good: fold extra SQL into the host page's single D1.batch()
ctx.onDispose(
  ssr.extendPageBatch("entry", ({ db, params }) => ({
    statements: [db.prepare("SELECT ... WHERE entry_id = ?").bind(params.entryId)],
    parse(results, state) {
      state.extra = results[0]?.results ?? [];
    },
  })),
);
```

### 10. Importing Vue or Raw `<svg>` in Islands vs `@openrin/ui/dom`

```ts
// ❌ Bad: importing Vue or concatenating raw <svg> markup inside an island
// ✅ Good: use el + lucideSvg from @openrin/ui/dom
import { el, lucideSvg } from "@openrin/ui/dom";
import { Send } from "lucide";

const btn = el("button", { type: "submit" }, lucideSvg(Send, 14), " Send");
```
