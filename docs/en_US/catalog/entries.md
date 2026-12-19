# Entries & Pages

`entries` is Rin's locked core content plugin. It provides unified multilingual post (`post`) management while remaining backward-compatible with legacy `type='page'` rows and their `/:slug` URLs—covering CRUD APIs, bulk status actions, Cloudflare Queue-backed Markdown compilation and HTML sanitization, RSS/Atom/JSON feeds, multilingual Sitemaps, and single or batch AI translation via Workers AI or OpenAI-compatible APIs. Header navigation is decoupled from entries and configured explicitly under **Settings → Navigation Menu**.

## Architecture Overview

`entries` follows Rin's edge-first architecture of lightweight writes, queued heavy compilation, and single-batch reads:

1. **Atomic writes & queued compilation**: Creating or updating an entry batches `entries`, `entry_translations`, and any plugin statements added via `entry:write-batch` into a single D1 `db.batch()` call, then enqueues `entries:compile-translation` tasks into Cloudflare Queue for `sanitizeRenderedHtml`, TOC extraction, feature detection (`hasCode`/`hasMath`/`hasMermaid`/`hasImages`), and plain-text extraction (with best-effort `entries_fts.plain_text` updates). When client-rendered HTML exceeds `96,000` bytes (`MAX_INLINE_QUEUE_HTML_BYTES`), it is staged in D1 and read by the Queue worker via `useStoredHtml: true`.
2. **Single-batch fast readers**: SSR pages (home, archive, entry detail) and public APIs share `fetchPublishedEntriesBatchFast` and `fetchEntryPageFast` from `@openrin/blog-core`, letting plugins such as `tags`, `media`, and `comments` attach related rows in the same D1 batch via `public:entries-contributors`, `public:entry-contributors`, and SSR `extendPageBatch`.
3. **Root-level Feeds & Sitemap**: `plugins/entries/src/server/feeds.ts` and `sitemap.ts` are mounted at site root paths (`/rss.xml`, `/atom.xml`, `/feed.json`, `/sitemap.xml`, plus localized variants) via `metaExtraRoutes` in `worker-hooks.ts`.

```text
plugins/entries/
├── rin.plugin.json
└── src/
    ├── server.ts                  # Server plugin entry, Queue handlers, AI settings, entry.published notifier
    ├── server/
    │   ├── routes-public.ts       # /v1/entries public list & detail routes
    │   ├── entries.ts             # /v1/admin/entries router assembly, delete & AI summary trigger
    │   ├── entries-list.ts        # Admin list & detail (entries:filter / entry:hydrate-batch-plan)
    │   ├── entries-create.ts      # POST create & compile task builder
    │   ├── entries-update.ts      # PUT update with unchanged-translation skip
    │   ├── entries-bulk.ts        # /batch publish/unpublish/pin/unpin/delete
    │   ├── entries-batch.ts       # /translate-batch routes
    │   ├── entries-stale-renders.ts # /stale-renders & server batch re-render
    │   ├── translation-compile.ts # entries:compile-translation Queue processor
    │   ├── ai.ts                  # /v1/admin/ai/translate endpoint
    │   ├── feeds.ts               # RSS 2.0 / Atom / JSON Feed 1.1 (mounted via worker-hooks)
    │   ├── sitemap.ts             # Multilingual hreflang Sitemap (mounted via worker-hooks)
    │   ├── notification-events.ts # 4-locale entry.published notification event & default templates
    │   └── mcp-tools.ts           # 5 MCP tool definitions
    ├── ai/
    │   ├── translate-entry.ts     # Entry translation orchestration
    │   ├── translate-job.ts       # Batch translation job state tracking
    │   └── translate-text.ts      # OpenAI / Workers AI block translation
    ├── migrations.ts              # 0001_init_entries.sql
    ├── ssr.tsx                    # Home/Archive/Detail SSR pages, nav items & site:stats Live Fragment
    ├── admin.ts                   # Admin routes, nav, settings sections & optional media injection
    └── admin/                     # EntriesPage, EntryEditorPage, batch translate & settings Vue components
```

## Manifest & Capabilities

| Manifest Field | Value |
| :--- | :--- |
| `id` | `entries` |
| `defaultEnabled` / `locked` | `true` / `true` (locked core plugin; cannot be disabled in Admin) |
| `ownedTables` | `["entries", "entry_translations"]` |
| Entrypoints | `server: ./src/server.ts`, `migrations: ./src/migrations.ts`, `ssr: ./src/ssr.tsx`, `admin: ./src/admin.ts`, `styles: ./src/styles.less`, `islands.EntryAdminActions: ./src/island-admin-actions.ts` |
| `serverCapabilities.routes` | `["/v1/entries", "/v1/admin/entries", "/v1/admin/ai"]` |
| `serverCapabilities.publicReadRoutes` | `["/v1/entries"]` |
| `serverCapabilities.events` | `["admin:settings-sections", "entry:after-publish", "user:before-delete"]` |
| `serverCapabilities.services` | `["queue", "mcp", "notifier"]` |
| Server DI `inject` | Required: `["router"]`; Optional: `["queue", "mcp", "markdown", "notifier"]` |
| SSR DI `inject` | Required: `["ssr"]` |
| Admin DI `inject` | Required: `["admin"]`; Optional: `["media"]` |

**Queue tasks, notifications & hooks**:
- **Queue tasks**: `entries:compile-translation` (compiles/sanitizes a translation row) and `ai-translate-entry` (translates an entry to a target locale; throws on non-final attempts to trigger Queue retry).
- **Notifier event**: `entry.published` with 4-locale (`en`, `zh-CN`, `zh-TW`, `ja`) default templates (variables: `siteName`, `title`, `entrySlug`, `entryType`, `url`, `timestamp`), automatically enqueued on `entry:after-publish` with the entry's real title.
- **User deletion guard**: Listens to `user:before-delete` and returns `{ blocked: true, messageKey: "users.cannotDeleteOwner" }` if the user still owns entries.
- **Settings section**: Registers `id: "ai"` (`ai.config` key, masked `apiKey`, exposes `workersAiBound` and `workersAiBindingName`).

## HTTP API & MCP Tools

### HTTP API

| Method | Path | Auth / Permission | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/entries` | Public | Paginated published entries; supports `type` (`post`/`page`), `tag`, `locale`, `limit` (default 20, max 50), `offset` |
| `GET` | `/api/v1/entries/:slug` | Public | Fetch a published post or page by `slug`; supports `locale` |
| `GET` | `/rss.xml`, `/:locale/rss.xml` | Public | RSS 2.0 feed (up to 30 posts, mounted via `worker-hooks.ts`) |
| `GET` | `/atom.xml`, `/:locale/atom.xml` | Public | Atom feed |
| `GET` | `/feed.json`, `/:locale/feed.json` | Public | JSON Feed 1.1 |
| `GET` | `/sitemap.xml` | Public | Multilingual `xhtml:link` Sitemap (up to 500 posts, 200 pages) |
| `GET` | `/api/v1/admin/entries` | `entries:manage:own` / `any` | Admin listing; supports `type`, `status`, pagination, and plugin `entries:filter` params |
| `GET` | `/api/v1/admin/entries/:id` | Owner or `entries:manage:any` | Fetch entry detail and all translations; pass `includeRenderedHtml=0` to omit compiled HTML |
| `POST` | `/api/v1/admin/entries` | `entries:manage:own` | Create entry; empty `slug` defaults to numeric ID (`post-<id>` on conflict), enqueues compilation |
| `PUT` | `/api/v1/admin/entries/:id` | Owner or `entries:manage:any` | Replace entry metadata and translations; unchanged translations skip recompilation |
| `PATCH` | `/api/v1/admin/entries/:id` | Owner or `entries:manage:any` | Quick-toggle `pinned` or `listed` state and bump the cache epoch |
| `DELETE` | `/api/v1/admin/entries/:id` | Owner or `entries:manage:any` | Delete entry, emit `media:sync-references` and `entry:after-delete` |
| `POST` | `/api/v1/admin/entries/batch` | `entries:manage:own` / `any` | Bulk `publish`, `unpublish`, `pin`, `unpin`, or `delete`; emits `entry:after-batch` |
| `GET` | `/api/v1/admin/entries/stale-renders` | `entries:manage:own` / `any` | List translations with `render_version < targetVersion` |
| `POST` | `/api/v1/admin/entries/stale-renders/rerender` | `entries:manage:own` / `any` | Batch re-render outdated translations on the Worker (`batchSize` default `10`, clamped `1..25`), best-effort sync `entries_fts`, and bump cache epoch |
| `POST` | `/api/v1/admin/entries/:id/ai-summary` | Owner or `entries:manage:any` | Enqueue `ai-summary` or invoke synchronous `ai-summary:generate` when override content is passed |
| `GET` | `/api/v1/admin/entries/translate-batch/status` | `entries:manage:own` / `any` | Read current batch translation job status and `queueBound` flag |
| `POST` | `/api/v1/admin/entries/translate-batch` | `entries:manage:own` / `any` | Start batch translation (Queue mode or client-driven browser step mode) |
| `POST` | `/api/v1/admin/entries/translate-batch/step` | `entries:manage:own` / `any` | Execute one translation step in browser-driven mode |
| `POST` | `/api/v1/admin/entries/translate-batch/cancel` | `entries:manage:own` / `any` | Cancel an active batch translation job |
| `POST` | `/api/v1/admin/ai/translate` | `admin` / `author` | Translate Markdown or text blocks interactively via configured AI provider |

### MCP Tools

| Tool Name | Mutating | Required Permission | Description |
| :--- | :---: | :--- | :--- |
| `list_entries` | No | `entries:manage:own` / `any` | Paginated listing filtered by `type` and `status` (max `limit: 100`) |
| `get_entry` | No | `entries:manage:own` / `any` | Fetch entry by ID; omits `renderedHtml`/`toc` by default unless `includeRenderedHtml`/`includeToc` is set; supports `locale` filter |
| `create_entry` | Yes | `entries:manage:own` / `any` | Create post/page with full `translations` array or shorthand `title` + `contentMd` |
| `update_entry` | Yes | `entries:manage:own` / `any` | Reads current entry state and merges updated fields or translations |
| `delete_entry` | Yes | `entries:manage:own` / `any` | Delete an entry by numeric ID |

## Database Tables & Migrations

Migration file: `src/migrations.ts` (`0001_init_entries.sql`).

### `entries`

| Column | Type & Constraints | Description |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Unique entry ID |
| `slug` | `TEXT NOT NULL` (unique index `entries_slug_unique`) | URL slug |
| `type` | `TEXT DEFAULT 'post' NOT NULL` | `post` or `page` |
| `status` | `TEXT DEFAULT 'draft' NOT NULL` | `draft`, `published`, or `archived` |
| `author_id` | `INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT` | Author user ID |
| `cover_image` | `TEXT` | Cover image URL |
| `pinned` / `listed` | `INTEGER DEFAULT 0` / `DEFAULT 1` | Pinned flag / visibility in public feeds and listings |
| `published_at` / `created_at` / `updated_at` | `TEXT` | ISO-8601 UTC timestamps |

Indexes: `entries_slug_unique (slug)`, `entries_feed_idx (type, status, listed, pinned, published_at)`, `entries_author_idx (author_id)`.

### `entry_translations`

| Column | Type & Constraints | Description |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Translation row ID |
| `entry_id` | `INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE` | Parent entry ID |
| `locale` | `TEXT NOT NULL` | Locale tag (unique with `entry_id`) |
| `title` / `summary` / `ai_summary` | `TEXT` | Title, manual summary, and AI-generated summary |
| `content_md` / `rendered_html` / `plain_text` | `TEXT` | Source Markdown, sanitized HTML, and extracted plain text |
| `toc_json` / `features_json` | `TEXT` | Heading TOC JSON and feature flags (`hasCode`/`hasMath`/`hasMermaid`/`hasImages`) |
| `render_version` / `render_mode` | `INTEGER DEFAULT 1` / `TEXT DEFAULT 'edge-fallback'` | Renderer version and mode (`browser-full` / `edge-fallback`) |
| `sort_order` / `updated_at` | `INTEGER DEFAULT 0` / `TEXT` | Translation display order and update timestamp |

Indexes: `entry_translations_entry_locale_unique (entry_id, locale)`, `entry_translations_locale_idx (locale)`, `entry_translations_render_state_idx (render_mode, render_version, entry_id)`, `entry_translations_render_version_idx (render_version, entry_id)`, `entry_translations_entry_order_idx (entry_id, sort_order, id)`.

## SSR Pages, Slots & Admin Extensions

### SSR Registrations (`src/ssr.tsx`)

- **Nav items**: `/` (`order: 0`, active on `/page/:page`) and `/archive` (`order: 10`).
- **SSR pages**:
  - `entries:home` (`priority: 10`, `mode: "home"`): matches `/` and `/page/:page`, renders `theme.pages.Home`.
  - `entries:archive` (`priority: 10`, `mode: "archive"`): matches `/archive`, groups up to 500 published posts by year descending, renders `theme.pages.Archive`.
  - `entries:detail` (`priority: -100`, `mode: "entry"`): low-priority fallback matching `/post/:slug` (`post`) and `/:slug` (`page`); declares slots `["entry:meta", "entry:after-content"]`, and emits a hidden `data-rin-prose-enhance` marker in `prepare()` when code, math, Mermaid, or images are present.
- **Live Fragment**: `site:stats` (`cacheable: true, maxAge: 30`), rendering the published listed entry count as `<span class="rin-live-stats" data-count="...">`.

### Admin Extensions (`src/admin.ts`)

- **Routes**: `/entries` (unified entry list including any legacy `type='page'` rows), `/entries/new`, `/entries/:id` (editing a legacy `page` row preserves its original type and `/:slug` URL).
- **Nav items**: `entries` (`section: "content", order: 10`). Header navigation links are configured explicitly under **Settings → Navigation Menu** rather than derived from entry types.
- **Settings slots**: injects `entries-reading` (`order: 3`) and `entries-ai` (`order: 20`) into `settings:sections`.
- **Exposed editor slots**:
  - `editor:actions` in `EntryEditorPage.vue` toolbar (`{ entryId, aiGenerating, onGenerateAiSummary }`).
  - `editor:meta` in `EntrySettingsDialog.vue` (`{ tagsText, currentTranslation }`).
- **Optional service consumption**: uses `ctx.inject(["media"])` to mount `media.ImagePickerDialog` for cover and inline image selection.

## Extension Points & Code Examples

Lifecycle events declared in `@openrin/blog-core/events`:

| Event | Dispatch Mode | Purpose |
| :--- | :--- | :--- |
| `entries:filter` | `serial` | Append SQL `WHERE` conditions and params to `GET /api/v1/admin/entries` |
| `entry:write-batch` | `serial` | Append relational writes to the same D1 `db.batch()` on create/update |
| `entry:hydrate-batch-plan` | `serial` | Append queries and result appliers to admin list/detail D1 batches |
| `public:entries-contributors` / `public:entry-contributors` | `waterfall` | Register `FastBatchContributor` instances for public API list/detail queries |
| `entry:after-create` / `entry:after-update` / `entry:after-delete` | `parallel` | Post-mutation side effects (e.g. FTS5 index sync) |
| `entry:after-publish` | `parallel` | Fired on initial publish or draft-to-published transition (`ai-summary`, notifications) |
| `entry:after-batch` | `parallel` | Fired after bulk actions with `{ db, action, entryIds }` |

### Example 1: Persist custom metadata inside the entry write batch

```ts
import "@openrin/blog-core/events";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";

export default defineServerPlugin({
  id: "reading-series",
  name: "Reading Series",
  inject: ["db"],
  apply(ctx) {
    const dbSvc = ctx.require("db");

    ctx.on("entry:write-batch", ({ entryId, body, statements, db }) => {
      const seriesSlug = typeof body.seriesSlug === "string" ? body.seriesSlug.trim() : "";
      if (!seriesSlug) return;
      const targetDb = db ?? dbSvc.raw;
      statements.push(
        targetDb
          .prepare("INSERT OR REPLACE INTO entry_series (entry_id, series_slug) VALUES (?, ?)")
          .bind(entryId, seriesSlug),
      );
    });

    ctx.on("entry:after-publish", async ({ entryId, slug }) => {
      console.log(`Published entry #${entryId}: /post/${slug}`);
    });
  },
});
```

### Example 2: Inject content into the `entry:after-content` SSR slot

```tsx
/** @jsxImportSource @openrin/jsx */
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";

export default defineSsrPlugin({
  id: "copyright-notice",
  inject: ["ssr"],
  apply(ctx) {
    const ssr = ctx.require("ssr");
    ctx.onDispose(
      ssr.addSlot("entry:after-content", ({ mode, model }) => {
        if (mode !== "entry") return null;
        const { entry } = model as { entry: { slug: string } };
        return <aside class="copyright-box">CC BY-NC-SA 4.0 · /post/{entry.slug}</aside>;
      }),
    );
  },
});
```
