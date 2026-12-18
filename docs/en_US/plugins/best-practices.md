# Best Practices & Pitfalls

This guide summarizes Rin's engineering constraints for Cloudflare Workers Free Tier, the strict Acyclic DAG, plugin lifecycle & data isolation, and security/UI discipline, followed by concrete anti-pattern vs fix comparisons.

## 1. Layer Boundaries & Acyclic DAG

Rin enforces a strictly downward Acyclic DAG across all workspace packages (`AGENTS.md`):

1. **Foundation**: `@openrin/contracts`, `@openrin/i18n`, `@openrin/markdown`, `@openrin/db`, `@openrin/ui`, `@openrin/plugin-kernel`.
2. **Edge Kernel**: `@openrin/edge-core` (depends only on `contracts` and `plugin-kernel`; zero business logic).
3. **Core & SDKs**: `@openrin/core`, `@openrin/theme-sdk`, `@openrin/admin-runtime / @openrin/admin-ui`.
   - **Themes & SSR plugins**: May only import `@openrin/theme-sdk`, `@openrin/ui`, `@openrin/i18n`, and `@openrin/contracts` (or `@openrin/contracts/lite`). **Never** import `@openrin/db` or `cloudflare:workers`.
   - **Admin extensions**: Communicate via HTTP using `@openrin/admin-runtime / @openrin/admin-ui`, `@openrin/ui`, `@openrin/contracts`, and `@openrin/plugin-kernel/admin`.
4. **Leaf Subpath Imports on Server**: In `server.ts`, always import from leaf subpaths rather than the `@openrin/server` root to keep cold-start bundle size minimal:
   - `@openrin/server/auth`
   - `@openrin/server/cache-scope`
   - `@openrin/server/task-queue`
   - `@openrin/server/errors`
   - `@openrin/server/host-settings-sections`
   - `@openrin/contracts/lite` (lightweight types and constants)

## 2. Cloudflare Free Tier 10ms CPU Rules

- **Ban `waitUntil`**: `execCtx.waitUntil(...)` is banned in production code. Offload heavy tasks (AI inference, webhooks, reindexing) to `TASK_QUEUE` (`max_batch_size: 1`) via `enqueueTask` from `@openrin/server/task-queue`.
- **Batch D1 Queries**: In SSR plugins, use `ssr.extendPageBatch("entry" | "entries", ...)` to fold extra SQL statements into the page's single `D1.batch()` round-trip instead of issuing sequential queries.
- **Workers-Native APIs Only**: Worker code (`server`, `ssr`) must use native APIs (`HTMLRewriter`, `CompressionStream("deflate-raw")`, `node:crypto` `scrypt`/`timingSafeEqual`, `node:buffer`). Never import `node:fs`, `node:child_process`, or native addons.

## 3. Lifecycle & Data Isolation

- **Wrap Every Registration in `ctx.onDispose(...)`**: Pass every `Disposer` returned by `router.route`, `router.lazy`, `queue.register`, `cron.register`, `resources.register`, `mcp.registerApiTool`, `ssr.addPage`, and `admin.addRoute` to `ctx.onDispose(...)` so disabling the plugin cleanly tears down everything in reverse order (LIFO).
- **Required vs Optional `inject`**: Put hard dependencies in top-level `inject: { required: ["router"] }`. Put collaborative services (`mcp`, `resources`, `queue`, `notifier`, `ssrMedia`) in `optional` or `ctx.inject(["mcp"], ...)` inside `apply` so disabling one plugin never breaks another.
- **Declare `serverCapabilities` for AOT Activation**: If your plugin subscribes to events like `admin:settings-sections` or `entry:after-publish`, list them in `rin.plugin.json` under `serverCapabilities.events`; otherwise AOT dispatch will not activate your plugin on cold start.
- **Implement `onUninstall`**: Declare `ownedTables` on your plugin and use `onUninstall({ db, kv })` for any extra cleanup (the host automatically drops `ownedTables`, KV keys, settings, and migration records during Purge).

## 4. Security & UI Discipline

- **Input Validation**: Validate all JSON payloads with `@openrin/contracts` (`v`) and `validateJson(Schema, errorKey)` from `@openrin/server/errors`. Never trust raw `await c.req.json()`.
- **Parameterized SQL**: Always use `sql` / `prepSql` from `@openrin/db` or `.bind(...)`. Never interpolate user input into SQL strings.
- **HTML Safety**: All user- or editor-supplied HTML/SVG must pass through `sanitizeRenderedHtml` from `@openrin/markdown/edge` (powered by `HTMLRewriter`).
- **Secret Masking**: Use `type: "secret"` in `PluginConfigSchema` (masked as `SECRET_MASK_SENTINEL` `"••••••••"` on read), and use `secretField` in `createJsonSettingsSection` to preserve unchanged secrets on save.
- **Bucket Separation**: Static site mirroring uses `SITE_BUCKET` (`resolveMirrorBucket`), while media uploads use `MEDIA_BUCKET` (`resolveR2Bucket`). Keep their origins and responsibilities separate.
- **Plugin-Local i18n**: Keep plugin-specific translations inside the plugin's own `src/i18n/` directory and register Admin dictionaries on demand via `admin.addLocaleLoader(...)` (and server error messages in `src/server.ts`) instead of coupling plugin strings into `@openrin/i18n` or `@openrin/blog-core`.
- **UI & Styling Discipline**: Admin (Vue 3) must use `@openrin/ui` `Rin*` primitives, Pure `.less` consuming global `var(--rin-*)` CSS custom properties directly (**never** write bare `@import "@openrin/ui/styles/*.less"` in plugin `.less` or Vue styles; no Tailwind), and `lucide-vue-next` (`:size="N"`, no hand-written `<svg>`). Client islands (`islands`) must be zero-Vue vanilla TS using `@openrin/ui/dom`. Themes customizing comments should override `--rin-comment-*` CSS variables and build pagination URLs via `buildPaginationHref` from `@openrin/theme-sdk`.

---

## Common Bad Practices vs Good Practices

### 1. Using `waitUntil` vs Enqueuing to `TASK_QUEUE`

```ts
// ❌ Bad: waitUntil is banned and risks exceeding the 10ms CPU cap
ctx.on("entry:after-publish", (payload) => {
  payload.execCtx?.waitUntil(sendWebhook(payload));
});

// ✅ Good: Enqueue to TASK_QUEUE for idempotent async execution
import { enqueueTask } from "@openrin/server/task-queue";

ctx.on("entry:after-publish", async (payload) => {
  if (!payload.env) return;
  await enqueueTask(payload.env as never, {
    type: "my-plugin:webhook",
    data: { entryId: payload.entryId },
  });
});
```

### 2. String-Concatenated SQL vs Parameterized `@openrin/db`

```ts
// ❌ Bad: Vulnerable to SQL injection
const rows = await db.prepare(`SELECT * FROM guestbook WHERE author = '${author}'`).all();

// ✅ Good: Parameterized via sql / prepSql
import { prepSql, sql } from "@openrin/db";

const rows = await prepSql(db, sql`SELECT * FROM guestbook WHERE author = ${author}`).all();
```

### 3. Leaking Registrations vs `ctx.onDispose`

```ts
// ❌ Bad: Route remains active after the plugin is disabled
apply(ctx) {
  const router = ctx.require("router");
  router.route("/v1/demo", demoRouter);
}

// ✅ Good: Register with ctx.onDispose for automatic LIFO teardown
apply(ctx) {
  const router = ctx.require("router");
  ctx.onDispose(router.route("/v1/demo", demoRouter));
}
```

### 4. Hard-Requiring Optional Services vs `ctx.inject`

```ts
// ❌ Bad: Plugin fails to boot whenever mcp is disabled
export default defineServerPlugin({
  id: "guestbook",
  inject: ["router", "mcp"],
  apply(ctx) { /* ... */ },
});

// ✅ Good: Declare mcp as optional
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
// ❌ Bad: Subscribes to admin:settings-sections, but AOT never activates it
{
  "manifestVersion": 2,
  "id": "digest",
  "server": "./src/server.ts"
}

// ✅ Good: Declare events and services explicitly
{
  "manifestVersion": 2,
  "id": "digest",
  "server": "./src/server.ts",
  "serverCapabilities": {
    "events": ["admin:settings-sections"]
  }
}
```

### 6. Skipping Input Validation vs `validateJson`

```ts
// ❌ Bad: Trusting unvalidated request JSON
app.post("/", async (c) => {
  const { author } = await c.req.json();
  // ...
});

// ✅ Good: Validate with @openrin/contracts + validateJson
app.post("/", validateJson(CreateSchema, "common.invalidInput"), async (c) => {
  const body = c.get("validatedJson") as v.InferOutput<typeof CreateSchema>;
  // ...
});
```

### 7. Unsanitized Live HTML vs `sanitizeRenderedHtml`

```ts
// ❌ Bad: Marking untrusted user HTML as trusted
live.fragment("bio", {
  trustedHtml: true,
  render: async () => userBioHtml,
});

// ✅ Good: Sanitize with HTMLRewriter-based sanitizeRenderedHtml
import { sanitizeRenderedHtml } from "@openrin/markdown/edge";

const live = new LiveEngineService({
  sanitizeHtml: (html) => sanitizeRenderedHtml(html),
});
```

### 8. Hardcoded Cache Headers vs `@openrin/server/cache-scope` Helpers

```ts
// ❌ Bad: Missing cache scope or hardcoding raw X-Rin-Cache-Scope / X-Rin-Mirror-Deferred strings
const app = new Router<ServerEnv>();
app.post("/", (c) => {
  c.header("X-Rin-Cache-Scope", `entry:${entryId}`);
  return c.json({ ok: true });
});

// ✅ Good: Use typed helpers from @openrin/server/cache-scope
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

### 9. Sequential D1 Queries in SSR vs `ssr.extendPageBatch`

```ts
// ❌ Bad: Issuing separate await db.prepare(...).all() calls per plugin
// ✅ Good: Fold into the core page's single D1.batch()
ctx.onDispose(
  ssr.extendPageBatch("entry", ({ db, params }) => ({
    statements: [db.prepare("SELECT ... WHERE entry_id = ?").bind(params.entryId)],
    parse(results, state) {
      state.extra = results[0]?.results ?? [];
    },
  })),
);
```

### 10. Importing Vue or Hand-Written `<svg>` in Islands vs `@openrin/ui/dom`

```ts
// ❌ Bad: Importing Vue in plugin islands or writing raw <svg> strings
// ✅ Good: Zero-Vue vanilla TS with el + lucideSvg
import { el, lucideSvg } from "@openrin/ui/dom";
import { Send } from "lucide";

const btn = el("button", { type: "submit" }, lucideSvg(Send, 14), " Send");
```
