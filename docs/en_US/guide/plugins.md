# Install & Manage Plugins

Rin bundles plugins and themes at build time during `bun run build`, so there is no runtime downloading. When no community plugins are configured, Rin makes no extra network requests and adds no extra bundle size.

## Installing Plugins

### Via Admin (GitHub App)

1. Open **Admin → Modules** and switch to the **Deploy & Updates** tab (alongside **Built-in** and **Community**), click **Create GitHub App**, and install it on your Rin repository.
2. Add a plugin or theme repository such as `openRin/theme-shiue#main`, or switch release channels (`release` / `rc` / `alpha` / `nightly` / source-built `dev`) on the same tab.
3. Click **Deploy**, and Admin will update the repository variables and trigger a GitHub Actions build.

> [!WARNING]
> Before switching to the source-built `dev` channel (built directly from `openRin/Rin` and `openRin/sdk` `main`) under **Deploy & Updates**, always export a `.zip` backup or back up your D1 database. The `dev` channel is unstable and not recommended for production sites.

### Manually via `RIN_PLUGINS`

You can also set `RIN_PLUGINS` in your build environment using newlines, commas, or spaces as separators (`#` starts a comment):

```env
RIN_PLUGINS="
  openRin/theme-shiue#main
  https://github.com/owner/rin-plugin-guestbook@v1.0.0
  https://github.com/owner/monorepo/tree/main/packages/my-plugin
"
```

If a plugin lives in a private repository, provide `GITHUB_TOKEN` in the build environment. For local development, point directly to a local directory:

```bash
RIN_PLUGINS="local:./my-plugin" bun run build
```

### Pruning Built-in Plugins

Rin bundles 21 default built-in plugins (9 platform core plugins from `openRin/sdk` + 12 built-in blog plugins) plus the `classic` theme; all blog packages and `@openrin/preset-blog` are published to npm across four channels (`release`, `rc`, `alpha`, and `nightly`), and `RIN_VERSION` plus the Admin **Deploy & Updates** tab also let you select the source-built `dev` channel (built directly from `main` in CI; never published to npm).

In your official template repository (`openRin/rin-template` using `@openrin/preset-blog`), pass a custom `plugins` list to `defineBlogAppConfig({ plugins: [...] })` in `rin.config.ts`. In contributor source checkouts or CI, you can also override the bundled set with `RIN_BUILTIN_PLUGINS`:

```bash
RIN_BUILTIN_PLUGINS="admin-console,auth,entries,media,renderer-jsx,themes,modules" bun run build
```

## Available Plugins

### Core Built-in Plugins (Locked, Always Bundled)

| ID | Description |
| :--- | :--- |
| `admin-console` | Admin dashboard, system notices, general settings, and R2 cache rules |
| `auth` | Authentication, sessions, PATs, GitHub OAuth, and RBAC |
| `entries` | Unified multi-lingual post management (preserving legacy page URLs) and Queue compilation |
| `renderer-jsx` | Edge SSR JSX renderer and Live Islands runtime |
| `modules` | Module toggling, plugin config, purge, and GitHub App deploy panel |

### Default Bundled Built-in Plugins

| ID | Default Runtime State | Description |
| :--- | :--- | :--- |
| `themes` | Enabled | Theme registry, settings, and active theme switching |
| `media` | Enabled | Media library, R2/S3 signed uploads, URL rewriting, and image variants |
| `tags` | Enabled | Entry tagging, tag cloud, and tag filtering |
| `comments` | Enabled | Nested comments, moderation, and Turnstile |
| `search` | Enabled | Multi-lingual D1 FTS5 full-text search |
| `moments` | Enabled | Short-form status stream and microblog |
| `friends` | Enabled | Blogroll links, applications, and Cron health checks |
| `analytics` | Enabled | Privacy-first PV counter and HyperLogLog UV tracking |
| `analytics-insights` | Enabled | Time-series visit & comment charts with tiered compaction |
| `ai-summary` | Disabled | OpenAI-compatible summaries and batch translation via Queue |
| `importer` | Enabled | Markdown, WordPress XML, and Rin `.zip` backup import/export |
| `notifications` | Enabled | Unified Notification Hub (Webhook, Resend, Cloudflare Email Sending, and plugin channels) |
| `mcp` | Enabled | Built-in Streamable HTTP MCP server (`/api/mcp`) |
| `r2-mirror` | Enabled | Pre-render public pages as static HTML in Cloudflare R2 for static-site speed and cache header settings |

> [!NOTE]
> The Edge Status suite (`monitors`, `incidents`, `status-page`, `theme-status`) has been moved to the standalone [`openRin/stats`](https://github.com/openRin/stats) repository.

### Official External Themes & Plugins

| Spec | Description |
| :--- | :--- |
| `openRin/theme-shiue#main` | Shiue community theme |
| `openRin/plugin-db-migrator#main` | Standalone official D1 database region migrator (requires 2 bound D1 databases + `TASK_QUEUE`) |
| `openRin/plugin-demo-mode` | Read-only demo sandbox mode and sample data seeder |
| `openRin/plugin-mailbox` | Cloudflare Email Routing receiver and admin-only three-panel inbox |
| `openRin/plugin-entry-notice` | Configurable per-post and per-page copyright/content notice block |
| `openRin/plugin-shortlinks` | Edge URL shortener (`/go/:code`, `/s/:code`) with atomic click stats, expiry, and MCP tools |
| `openRin/plugin-reactions` | Lightweight post emoji reactions & tipping pill bar with zero-extra-RTT SSR |
| `openRin/plugin-friend-circle` | Friend Circle RSS/Atom/JSON Feed aggregator timeline with scheduled sync and random neighbor jump |
| `openRin/plugin-media-shelf` | Anime, books, movies & games shelf (`/shelf`) with optional Bangumi public collection sync and MCP tools |

## Building Your Own Plugin or Theme

If you want to build a plugin or theme yourself, check out the developer guides:

- [Plugin Architecture & Manifest (`rin.plugin.json`)](../plugins/overview.md): Manifest fields, entrypoints, disabling, and purging.
- [Theme Development Guide](../plugins/theme-development.md): Directory layout, required pages, slots, and styling.
- [Feature Plugin Development](../plugins/module-development.md): Server routes, KV storage, MCP tools, and D1 migrations.
- [Admin Console Extensions](../plugins/admin-extensions.md): Declarative CRUD resources and custom Vue extensions.
- [Local Dev, Testing & Publishing](../plugins/testing-and-publishing.md): Developing with `local:` and writing unit tests.

### Minimal Plugin Example

```bash
bun add -D @openrin/plugin-kernel @openrin/contracts @openrin/theme-sdk
```

`rin.plugin.json`:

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

`src/server.ts`:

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
