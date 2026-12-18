# Blog Plugins & Themes

All blogging capabilities in Rin are implemented as standard `manifestVersion: 2` plugins and themes. They share the exact same `@openrin/plugin-kernel` dependency injection container, AOT capability dispatch, and isolated D1 migration lifecycle as community plugins.

- Generic platform plugins (`admin-console`, `auth`, `turnstile`, `oauth-github`, `renderer-jsx`, `themes`, `notifications`, `modules`, `mcp`) live in `openRin/sdk` as `@openrin/plugin-*`.
- This catalog documents the **13 built-in blog plugins** in `openRin/Rin` under `plugins/*` and the default **Rin Classic** theme under `packages/theme-classic`. The D1 region migration utility [`openRin/plugin-db-migrator`](https://github.com/openRin/plugin-db-migrator) is maintained as a standalone official plugin and can be installed on demand via `RIN_PLUGINS="openRin/plugin-db-migrator#main"`.

> For manifest schemas, AOT route compilation, and runtime lifecycle details, see [Architecture & Manifest](../plugins/overview.md).

## Catalog Overview

### Content & Search

| Plugin ID | Name | Default Enabled | Locked | Source Directory | Summary |
| :--- | :--- | :---: | :---: | :--- | :--- |
| `entries` | [Entries & Pages](./entries.md) | Yes | Yes | `plugins/entries` | Unified multilingual post management (preserving legacy page URLs), Queue-backed Markdown compilation, RSS/Atom/JSON feeds, Sitemap, and AI translation |
| `media` | [Media Library](./media.md) | Yes | No | `plugins/media` | R2/S3 uploads & presigned direct PUT, responsive image variants, reference tracking, URL rewriting, and orphan cleanup |
| `tags` | [Tags](./tags.md) | Yes | No | `plugins/tags` | Atomic tag writes, SSR batch query contributors, tag cloud directory, and `/tags/:slug` archive pages |
| `categories` | [Categories](./categories.md) | No | No | `plugins/categories` | Opt-in hierarchical categories, breadcrumb & descendant post aggregation, admin tree UI, and `/categories/:slug` archive pages |
| `moments` | [Moments](./moments.md) | Yes | No | `plugins/moments` | Short-form microblog stream, multilingual moment notes, image attachments, and dedicated admin editor |
| `search` | [Full-Text Search](./search.md) | Yes | No | `plugins/search` | D1 FTS5 (`unicode61`) search with SQL `LIKE` fallback, zero-Vue search island, and `search` DI service |

### Interaction

| Plugin ID | Name | Default Enabled | Locked | Source Directory | Summary |
| :--- | :--- | :---: | :---: | :--- | :--- |
| `comments` | [Comments](./comments.md) | Yes | No | `plugins/comments` | Threaded guest/member comments, Turnstile verification, admin moderation, notification events, and zero-Vue comment island |
| `friends` | [Friends](./friends.md) | Yes | No | `plugins/friends` | Blogroll directory, public application island with avatar crop/upload, avatar localization, Cron health checks, and Declarative Resource registration |

### Operations & AI

| Plugin ID | Name | Default Enabled | Locked | Source Directory | Summary |
| :--- | :--- | :---: | :---: | :--- | :--- |
| `analytics` | [Analytics](./analytics.md) | Yes | No | `plugins/analytics` | Privacy-first PV counter, HyperLogLog UV estimation, and dashboard overview |
| `analytics-insights` | [Analytics Insights](./analytics-insights.md) | Yes | No | `plugins/analytics-insights` | Time-series stacked charts for visits and comments with tiered Cron compaction |
| `ai-summary` | [AI Summary](./ai-summary.md) | No | No | `plugins/ai-summary` | Async AI summary generation via Workers AI or OpenAI-compatible APIs |
| `importer` | [Data Importer](./importer.md) | Yes | No | `plugins/importer` | Import and export for Markdown, WordPress XML, and Rin JSON archives |
| `r2-mirror` | [Static Page Cache](./r2-mirror.md) | Yes | No | `plugins/r2-mirror` | Pre-render public pages to Cloudflare R2 for static-site speed and cache header settings |

### Themes

| Theme ID | Name | Default Enabled | Locked | Source Directory | Summary |
| :--- | :--- | :---: | :---: | :--- | :--- |
| `classic` | [Rin Classic Theme](./theme-classic.md) | Yes | No | `packages/theme-classic` | Default built-in theme with floating navbar, soft canvas, borderless rounded cards, and full page templates |

## Cross-Plugin Architecture

```mermaid
flowchart TB
  subgraph Content["Content & Media Core"]
    ENTRIES["entries (locked)"]
    MEDIA["media"]
    TAGS["tags"]
    CATEGORIES["categories"]
    SEARCH["search"]
    MOMENTS["moments"]
  end

  subgraph Community["Community & Interaction"]
    COMMENTS["comments"]
    FRIENDS["friends"]
  end

  subgraph Ops["Analytics, AI & Ops"]
    ANALYTICS["analytics"]
    INSIGHTS["analytics-insights"]
    AISUM["ai-summary"]
    MIRROR["r2-mirror"]
  end

  TAGS -- "entry:write-batch / entry:hydrate-batch-plan / contributors" --> ENTRIES
  CATEGORIES -- "entry:write-batch / entry:hydrate-batch-plan / contributors" --> ENTRIES
  SEARCH -- "entry:after-* FTS5 sync" --> ENTRIES
  AISUM -- "entry:after-publish / ai-summary:generate" --> ENTRIES
  MEDIA -- "media:sync-references / ssrMedia / admin media" --> ENTRIES
  MEDIA -- "media:sync-references / ssrMedia" --> MOMENTS
  MEDIA -- "media:store-image / media:sync-references / ssrMedia" --> FRIENDS
  MEDIA -- "media:sync-references" --> COMMENTS
  COMMENTS -- "entry:after-content slot / analytics:overview-batch" --> ENTRIES
  COMMENTS -- "comment:after-create" --> INSIGHTS
  COMMENTS -- "analytics:overview-batch" --> ANALYTICS
  FRIENDS -- "analytics:overview-batch" --> ANALYTICS
```

## Source Tree Convention

Blog plugins organize code by target runtime so `@openrin/cli` can split and bundle each target statically:

```text
plugins/<id>/
├── rin.plugin.json        # manifestVersion: 2 metadata & serverCapabilities
├── package.json
└── src/
    ├── server.ts          # Worker server entrypoint (defineServerPlugin)
    ├── server/            # Routers, fast readers, MCP tools, settings sections, helpers
    ├── migrations.ts      # D1 SQL migrations (PluginMigration[])
    ├── ssr.tsx            # SSR pages, nav items, slots, live fragments & page batch hooks
    ├── ssr/               # Optional: SSR view components
    ├── admin.ts           # Vue 3 Admin SPA entrypoint (defineAdminPlugin)
    ├── admin/             # Vue pages, settings sections, API clients & composables
    ├── island.ts          # Zero-Vue client island entrypoint (DOM / @openrin/ui/dom)
    └── island/            # Optional: client island helper modules
```

## API Mount Prefix Convention

Routes declared in `rin.plugin.json` (`serverCapabilities.routes`) and registered via `router.lazy("/v1/...", ...)` omit the `/api` prefix. `@openrin/web-host` mounts the API router at `/api`, so external HTTP callers always hit `/api/v1/...`.
