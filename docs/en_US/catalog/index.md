# Blog Plugins & Themes

All of Rin's blogging capabilities are implemented as standard plugins and theme packages sharing the same `manifestVersion: 2` specification, `@openrin/plugin-kernel` DI container, and isolated D1 migrations as community plugins.

- **Platform core plugins (7)**: `admin-console`, `auth`, `renderer-jsx`, `themes`, `notifications`, `modules`, and `mcp` live in `openRin/sdk`. See [Platform Core Plugins](/en/sdk/plugins).
- **Built-in blog plugins (14) & default theme (1)**: Live under `plugins/*` and `packages/theme-classic` in `openRin/Rin`.
- **Official standalone extensions**: Repos like [`openRin/plugin-oauth-oidc`](/en/ecosystem/plugin-oauth-oidc), [`openRin/plugin-turnstile`](/en/ecosystem/plugin-turnstile), and [`openRin/plugin-db-migrator`](https://github.com/openRin/plugin-db-migrator) install on demand via `RIN_PLUGINS` or the Admin console. See [Ecosystem Extensions](/en/ecosystem/plugin-mailbox).

> Looking for the directory layout, `/v1/...` route prefix convention, AOT compilation, or plugin lifecycle? Read [Architecture & Manifest](../plugins/overview.md).

## Overview

### Content & Interaction

| Plugin | ID | Default | Admin Entry | Optional Bindings | Summary |
| :--- | :--- | :---: | :--- | :--- | :--- |
| [Entries & Pages](./entries.md) | `entries` | Yes (Locked) | Entries | `ai`, `TASK_QUEUE` | Multilingual posts, password protection, pinning, RSS/Sitemap & AI translation |
| [Media Library](./media.md) | `media` | Yes | Media | `r2`, `images`, `TASK_QUEUE` | R2/S3 uploads, presigned direct PUT, compression, BlurHash & live ref protection |
| [Tags](./tags.md) | `tags` | Yes | Inline in editor | None | Article tags, tag cloud & `/tags/:slug` archive pages |
| [Categories](./categories.md) | `categories` | No | Categories | None | Hierarchical tree categories, breadcrumbs & `/categories/:slug` archives |
| [Post Revisions](./revisions.md) | `revisions` | No | Editor header | `TASK_QUEUE` | Automatic edit snapshots, line-level diff viewer & lossless rollback |
| [Comments](./comments.md) | `comments` | Yes | Comments | `turnstile`, `rateLimiter` | Nested discussions, moderation, reader emails, sort toggle & popover/drawer UI |
| [Full-Text Search](./search.md) | `search` | Yes | None | `rateLimiter`, `TASK_QUEUE` | D1 FTS5 (`unicode61`) + CJK `LIKE` fallback search with pagination |
| [Moments](./moments.md) | `moments` | Yes | Moments | `TASK_QUEUE` | Short-form microblog stream, multilingual notes, image attachments & wide editor |
| [Friends](./friends.md) | `friends` | Yes | Friends | `turnstile`, `rateLimiter`, `TASK_QUEUE` | Blogroll, self-service apply, drag reorder, avatar recompression & health checks |

### Analytics, AI & Ops

| Plugin | ID | Default | Admin Entry | Optional Bindings | Summary |
| :--- | :--- | :---: | :--- | :--- | :--- |
| [Analytics](./analytics.md) | `analytics` | Yes | Dashboard widget | `rateLimiter` | Privacy-first PV counter & HyperLogLog UV estimation |
| [Analytics Insights](./analytics-insights.md) | `analytics-insights` | Yes | Insights | `analyticsEngine` | Stacked time-series charts with 3-tier auto compaction |
| [AI Summary](./ai-summary.md) | `ai-summary` | No | Editor actions | `ai`, `TASK_QUEUE` | Async article summaries via Workers AI or OpenAI-compatible APIs |
| [Importer & Backup](./importer.md) | `importer` | Yes | System → Import/Export | `r2` | Markdown, WordPress XML & Rin ZIP archive import/export |
| [Static Page Cache](./r2-mirror.md) | `r2-mirror` | Yes | Settings → Static Page Cache | `SITE_BUCKET`, `TASK_QUEUE` | R2 pre-rendering for public pages & cache-header policy settings |

### Built-in Theme

| Theme | ID | Default | Admin Entry | Optional Bindings | Summary |
| :--- | :--- | :---: | :--- | :--- | :--- |
| [Rin Classic Theme](./theme-classic.md) | `classic` | Yes | Settings → Appearance | None | Floating/compact navbar, soft canvas, 11 complete templates & built-in theme toggle |

## Collaboration Diagram

```mermaid
flowchart TB
  subgraph Content["Content & Interaction"]
    ENTRIES["entries (locked)"]
    MEDIA["media"]
    TAGS["tags"]
    CATEGORIES["categories"]
    REVISIONS["revisions"]
    SEARCH["search"]
    MOMENTS["moments"]
    COMMENTS["comments"]
    FRIENDS["friends"]
  end

  subgraph Ops["Analytics, AI & Ops"]
    ANALYTICS["analytics"]
    INSIGHTS["analytics-insights"]
    AISUM["ai-summary"]
    MIRROR["r2-mirror"]
  end

  TAGS -- "entry:write-batch / contributors" --> ENTRIES
  CATEGORIES -- "entry:write-batch / contributors" --> ENTRIES
  REVISIONS -- "entry:before-update snapshots" --> ENTRIES
  SEARCH -- "entry:after-* sync FTS5" --> ENTRIES
  AISUM -- "entry:after-publish / ai-summary:generate" --> ENTRIES
  MEDIA -- "media:sync-references / ssrMedia" --> ENTRIES
  MEDIA -- "media:sync-references / ssrMedia" --> MOMENTS
  MEDIA -- "media:store-image / media:sync-references" --> FRIENDS
  MEDIA -- "media:sync-references" --> COMMENTS
  COMMENTS -- "entry:after-content / overview-batch" --> ENTRIES
  COMMENTS -- "comment:after-create" --> INSIGHTS
  ANALYTICS -- "analytics-insights-sink" --> INSIGHTS
  COMMENTS -- "analytics:overview-batch" --> ANALYTICS
  FRIENDS -- "analytics:overview-batch" --> ANALYTICS
  MIRROR -- "cache-scope / queue sync" --> ENTRIES
```
