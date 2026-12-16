# Feature Modules & Server Hooks

Feature modules (`kind: "module"`) can register custom API endpoints, global API middleware, scheduled Cron jobs, storefront navigation links, and SSR `<head>` / `</body>` HTML snippets. The official sandbox plugin [`openRin/plugin-demo-mode`](https://github.com/openRin/plugin-demo-mode) demonstrates all three server hooks: routes, write-guard middleware, and hourly Cron resets.

---

## `RinFeatureModulePlugin` Contract

The module `entry` declared in `rin-plugin.json` exports a default `RinFeatureModulePlugin` object:

```ts
export interface RinFeatureModulePlugin {
  id: string;
  name: string;
  description?: string;
  version?: string;
  defaultEnabled?: boolean;
  navItem?: { label: string; path: string };
  createApiRoutes?: () => Router;
  apiMiddleware?: MiddlewareHandler;
  onScheduled?: (ctx: RinPluginScheduledContext) => Promise<void>;
  headHtml?: (ctx: RinPluginHtmlContext) => string;
  bodyEndHtml?: (ctx: RinPluginHtmlContext) => string;
}
```

---

## API Routes (`createApiRoutes`)

### Mounting & Feature Guarding

- Routes returned by `createApiRoutes()` are mounted automatically under `/api/v1/plugins/<id>`.
- Unless locked by `RIN_FORCE_PLUGINS`, every sub-route is guarded by `requireFeature("<id>")` and returns `403 MODULE_DISABLED` when turned off in **Admin → Modules**.
- Read `c.get("user")` if an endpoint requires an authenticated admin/member session.

### Using `Router` & Validator `v` from `@openrin/contracts`

```ts
import { type RinD1Database, type RinFeatureModulePlugin, Router, v } from "@openrin/contracts";

const SignGuestbookSchema = v.object({
  nickname: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(40)),
  message: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(500)),
});

const plugin: RinFeatureModulePlugin = {
  id: "guestbook",
  name: "Guestbook",
  version: "1.0.0",
  defaultEnabled: true,

  createApiRoutes() {
    const app = new Router();

    app.get("/messages", async (c) => {
      const db = (c.env as { DB: RinD1Database }).DB;
      const limit = Math.min(50, Math.max(1, Number(c.req.query("limit")) || 20));
      const res = await db
        .prepare("SELECT id, nickname, message, created_at FROM plugin_guestbook_items ORDER BY id DESC LIMIT ?")
        .bind(limit)
        .all();
      return c.json({ items: res.results ?? [] });
    });

    app.post("/messages", async (c) => {
      const raw = await c.req.json().catch(() => null);
      const parsed = v.safeParse(SignGuestbookSchema, raw);
      if (!parsed.success) {
        return c.json(
          { error: { code: "VALIDATION_ERROR", message: parsed.issues[0]?.message ?? "Invalid input" } },
          400,
        );
      }
      const db = (c.env as { DB: RinD1Database }).DB;
      const now = new Date().toISOString();
      await db
        .prepare("INSERT INTO plugin_guestbook_items (nickname, message, created_at) VALUES (?, ?, ?)")
        .bind(parsed.output.nickname, parsed.output.message, now)
        .run();
      return c.json({ ok: true }, 201);
    });

    return app;
  },
};

export default plugin;
```

Common `RouterContext` helpers:
- **Request**: `c.req.param("id")`, `c.req.query("q")`, `c.req.header("Authorization")`, `c.req.json()`, `c.req.raw`
- **Response**: `c.json(data, status)`, `c.text(str, status)`, `c.body(body, status)`, `c.redirect(url, status)`, `c.header(name, val)`
- **Cookies**: `getCookie(c, name)`, `setCookie(c, name, val, opts)`, `deleteCookie(c, name, opts)` (from `@openrin/contracts/router`)
- **Bindings & Async**: `c.env` (`DB`, env vars), `c.executionCtx?.waitUntil(...)`

---

## D1 Database Access

Access `RinD1Database` via `c.env.DB` in routes or `ctx.db` in `onScheduled`:

- **Table Naming**: Prefix custom tables with `plugin_<id>_*` to avoid collisions with core tables (`entries`, `site_settings`, `users`, etc.).
- **Idempotent Bootstrap**: Run `CREATE TABLE IF NOT EXISTS ...` lazily (cached via a module-level promise per isolate) if your plugin stores state in its own tables.
- **Cache Epoch Coordination**: Whenever a plugin mutates data displayed on public SSR pages, bump `cache.epoch` in `site_settings` so edge caches and R2 mirror HTML stay consistent.

---

## Global API Middleware (`apiMiddleware`)

Use `apiMiddleware` to intercept or enforce policies across all `/api/*` endpoints:

- **Execution Order**: Runs after `serverTimingMiddleware`, `d1SessionMiddleware`, `dynamicCorsMiddleware`, and `resolveAuthMiddleware`, and before route handlers.
- **Enablement Gating**:
  - Standard modules (`RIN_PLUGINS`): runs only when the module is active in `site_settings`.
  - Locked modules (`RIN_FORCE_PLUGINS`): runs unconditionally.
- **Clone Before Reading Body**: Always call `await c.req.raw.clone().json()` if inspecting JSON payloads so downstream route handlers can still read the request body.

Example (adapted from `openRin/plugin-demo-mode/src/guard.ts`):

```ts
import type { MiddlewareHandler } from "@openrin/contracts";

export const demoApiMiddleware: MiddlewareHandler = async (c, next) => {
  if (c.req.method === "GET" || c.req.method === "HEAD" || c.req.method === "OPTIONS") {
    await next();
    return;
  }
  const { pathname } = new URL(c.req.url);
  if (/\/v1\/users(?:\/|$)/.test(pathname)) {
    return c.json(
      { error: { code: "FORBIDDEN", message: "Action disabled in Demo Mode" } },
      403,
    );
  }
  await next();
};
```

---

## Scheduled Cron Jobs (`onScheduled`)

When `triggers.crons` is configured in `wrangler.jsonc` (or Cloudflare Dashboard), Rin calls `mod.onScheduled({ db, env, controller, ctx })` for every active community module:

```ts
async onScheduled({ db, env }) {
  // 1. Perform periodic cleanup or external sync
  // 2. Bump `cache.epoch` in `site_settings` if public pages changed
}
```

### Automatic Edge & R2 Mirror Refresh

If `cache.epoch` in `site_settings` increases after `onScheduled` runs, `apps/web/src/handlers/background.ts` automatically:
1. Invalidates isolate memory caches;
2. Invalidates PoP edge cache epoch (`caches.default`);
3. Runs `syncMirrorFull` to rebuild R2 Write-Through Mirror static HTML when `SITE_BUCKET` and `SITE_ORIGIN` are configured.

---

## Public SSR Integration & Security

- **`navItem`**: `{ label: "Guestbook", path: "/guestbook" }` appends a localized link (`buildLocalizedPath`) to theme navigation bars.
- **`headHtml(ctx)` / `bodyEndHtml(ctx)`**: Receives `{ siteName, locale, pathname }` and returns raw HTML inserted into `<head>` or before `</body>`. Always add `data-cfasync="false"` to any emitted `<script>` tag so Cloudflare Rocket Loader does not rewrite it.
- **`styles`**: Declaring `"styles": "./src/styles.less"` in `rin-plugin.json` automatically loads the compiled stylesheet on public pages while the module is enabled.
- **HTML Safety**: Pass any user-authored HTML/SVG through `sanitizeRenderedHtml()` from `@openrin/markdown/edge`.
- **R2 Mirror Mutations**: Successful non-GET requests to `/api/v1/plugins/<id>/*` (except `analytics-insights`) automatically trigger R2 mirror sync in `handleApiRequest`.
