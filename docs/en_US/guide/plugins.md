# Install & Manage Plugins

Rin bundles plugins and themes at build time so there is no runtime downloading. When no community plugins are configured, Rin makes zero extra network requests and adds zero extra bundle size.

## Installing Plugins

### Via Admin

1. Open **Admin → Modules**, switch to the **Deploy & Updates** tab, click **Create GitHub App**, and install it on your Rin repository.
2. Add a plugin or theme repository (for example `openRin/theme-shiue#main`), or switch release channels (`release` / `nightly` / source-built `dev`; legacy `rc`/`alpha` alias `release`) on the same tab.
3. Click **Deploy** to update repository variables and trigger a GitHub Actions build.

![Admin Modules and dependency management page](/screenshots/admin-modules.webp)

> [!WARNING]
> Before switching to the source-built `dev` channel (built directly from `main`), export a `.zip` backup or back up your D1 database. The `dev` channel is unstable and not recommended for production sites.

### Manually via Config

You can list external repositories in the `RIN_PLUGINS` build variable (separated by newlines, commas, or spaces; `#` starts a comment):

```env
RIN_PLUGINS="
  openRin/theme-shiue#main
  https://github.com/owner/rin-plugin-guestbook@v1.0.0
  https://github.com/owner/monorepo/tree/main/packages/my-plugin
"
```

Provide `GITHUB_TOKEN` in the build environment for private repositories. For local development, point straight to a local directory:

```bash
RIN_PLUGINS="local:./my-plugin" bun run build
```

<details>
<summary>Trimming built-in plugins</summary>

Rin bundles **23 built-in plugins** by default (9 platform core plugins from `openRin/sdk` + 14 built-in blog plugins) plus the `classic` theme, published alongside `@openrin/preset-blog` to two primary npm channels (`release` and `nightly`, with `rc`/`alpha` maintained as monotonically synced aliases for `release`; `dev` is built directly from `main` in CI).

- In your official template repository (`openRin/rin-template`), pass a custom `plugins` array to `defineBlogAppConfig({ plugins: [...] })` in `rin.config.ts`.
- In contributor source checkouts or CI, override the bundled set with `RIN_BUILTIN_PLUGINS`:

```bash
RIN_BUILTIN_PLUGINS="admin-console,auth,entries,media,renderer-jsx,themes,modules" bun run build
```

</details>

## Available Plugins

### Platform Core Plugins (9)

Generic edge platform plugins maintained in `openRin/sdk` (`admin-console`, `auth`, `renderer-jsx`, and `modules` are locked):

| ID | Locked | Default State | Description |
| :--- | :---: | :---: | :--- |
| [`admin-console`](/en/sdk/plugins/admin-console) | Yes | Enabled | Admin dashboard, system notices, and general site settings |
| [`auth`](/en/sdk/plugins/auth) | Yes | Enabled | Authentication, sessions, API tokens, and RBAC |
| [`renderer-jsx`](/en/sdk/plugins/renderer-jsx) | Yes | Enabled | Edge SSR JSX renderer and Live Islands runtime |
| [`modules`](/en/sdk/plugins/modules) | Yes | Enabled | Module toggling, plugin config, purge, and GitHub App deploy panel |
| [`themes`](/en/sdk/plugins/themes) | No | Enabled | Theme registry, settings, and active theme switching |
| [`notifications`](/en/sdk/plugins/notifications) | No | Enabled | Unified Notification Hub (Webhook, Resend, Cloudflare Email Sending) |
| [`mcp`](/en/sdk/plugins/mcp) | No | Enabled | Built-in Streamable HTTP MCP server (`/api/mcp`) |

> Generic OAuth2 / OIDC login ([`plugin-oauth-oidc`](/en/ecosystem/plugin-oauth-oidc)) and Cloudflare Turnstile ([`plugin-turnstile`](/en/ecosystem/plugin-turnstile)) are standalone official plugins installed on demand via `RIN_PLUGINS`.

### Built-in Blog Plugins (14)

Blog domain plugins under `plugins/*` in `openRin/Rin` (`entries` is locked):

| ID | Locked | Default State | Description |
| :--- | :---: | :---: | :--- |
| [`entries`](../catalog/entries.md) | Yes | Enabled | Unified multilingual post management (preserving legacy page URLs), async compilation, and feeds |
| [`media`](../catalog/media.md) | No | Enabled | Media library, R2/S3 signed uploads, URL rewriting, and image variants |
| [`tags`](../catalog/tags.md) | No | Enabled | Entry tagging, tag cloud, and tag filtering |
| [`categories`](../catalog/categories.md) | No | Disabled | Opt-in hierarchical categories, breadcrumbs, and descendant aggregation |
| `revisions` | No | Disabled | Opt-in post revision snapshots, line diffs, and lossless restore |
| [`comments`](../catalog/comments.md) | No | Enabled | Nested comments, moderation, reader email notices, and Turnstile |
| [`search`](../catalog/search.md) | No | Enabled | Multilingual D1 FTS5 full-text search |
| [`moments`](../catalog/moments.md) | No | Enabled | Short-form status stream and microblog |
| [`friends`](../catalog/friends.md) | No | Enabled | Blogroll links, self-service applications, avatar localization, and health checks |
| [`analytics`](../catalog/analytics.md) | No | Enabled | Privacy-first PV counter and HyperLogLog UV tracking |
| [`analytics-insights`](../catalog/analytics-insights.md) | No | Enabled | Time-series visit & comment charts with tiered compaction |
| [`ai-summary`](../catalog/ai-summary.md) | No | Disabled | OpenAI-compatible / Workers AI summaries and batch translation |
| [`importer`](../catalog/importer.md) | No | Enabled | Markdown, WordPress XML, and Rin `.zip` backup import/export |
| [`r2-mirror`](../catalog/r2-mirror.md) | No | Enabled | Static Page Cache and cache header policy management |

> [!NOTE]
> The Edge Status suite (`monitors`, `incidents`, `status-page`, `theme-status`) now lives in the standalone [`openRin/stats`](https://github.com/openRin/stats) repository.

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
| `openRin/plugin-guestbook` | Postcard guestbook & toggleable danmaku wall (`/guestbook`) with mood stickers, owner replies, moderation, Turnstile, and R2 mirror hydration |
| `openRin/plugin-now` | IndieWeb `/now` status page (with automatic snapshot archive) and `/uses` gear list — zero-JS SSR with MCP tools |
| `openRin/plugin-blog-cards` | Edge-generated dynamic SVG blog cards & shields-style badges (`/cards/*.svg`) with 4 themes and a live Admin preview studio |
| `openRin/plugin-polls` | Article-embedded (`slots.afterProse`) and standalone `/polls` voting with single/multi choice, SHA-256 dedup, and R2 mirror hydration |
| `openRin/plugin-downloads` | Article-embedded (`slots.afterProse`) and standalone `/downloads` download panels with multi-mirror links, copyable extract codes, live click counts, and R2 mirror hydration |
| `openRin/plugin-showcase` | Product galleries (`/apps`) and landing pages (`/apps/:slug`) with optional homepage takeover, multi-platform vector download buttons, screenshot lightbox, JSON Feed 1.1 (`_openrin_product`) export, and `showcase:after-content` slot |
| `openRin/plugin-custom-fields` | Structured global schema and optional per-entry ad-hoc key-value custom fields, synced atomically via `pluginMeta` and hidden on protected entries |
| `openRin/plugin-comment-meta` | Commenter coarse geo-location, OS, and browser display (never exposing IPs publicly), with optional admin IP retention modes, GDPR notice, and one-click IP purge |

## Building Your Own Plugin or Theme

Ready to build a custom extension? Start with [Architecture & Manifest](../plugins/overview.md) for the `rin.plugin.json` spec and minimal starter code:

- [Theme Development](../plugins/theme-development.md): Directory layout, required pages, slots, and styling.
- [Feature Modules & Server](../plugins/module-development.md): Server routes, KV storage, MCP tools, and D1 migrations.
- [Admin UI Extensions](../plugins/admin-extensions.md): Declarative CRUD resources and custom Vue extensions.
- [Testing & Publishing](../plugins/testing-and-publishing.md): Developing with `local:` and writing unit tests.
