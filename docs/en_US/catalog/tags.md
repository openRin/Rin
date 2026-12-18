# Tags

`tags` adds article tagging, a tag cloud directory, tag archive pages, and tag-based filtering across public and admin endpoints. It is Rin's reference example of non-invasive extension over `entries`: instead of modifying `entries` source code, it hooks into `entries`'s write, hydration, filter, and SSR batch pipelines so everything executes inside a single D1 batch.

## Architecture Overview

1. **Atomic tag writes**: Subscribes to `entry:write-batch`, normalizes incoming `tagSlugs` with Unicode-aware `slugify()`, and pushes `INSERT OR IGNORE INTO tags` and `entry_tags` statements directly into the entry's `db.batch()`.
2. **Zero-extra-RTT hydration & filtering**:
   - Admin list/detail endpoints receive `tagSlugs` and `?tag=` filtering via `entry:hydrate-batch-plan` and `entries:filter`.
   - Public APIs and SSR pages register `tagsEntriesContributor` and `tagsEntryContributor` via `public:entries-contributors`, `public:entry-contributors`, and `ssr.extendPageBatch("entries" | "entry")` to populate `tagsByEntry`, `entryTags`, and `matchedTag`.
3. **No standalone Admin or Island bundle**: Tags are edited directly through `entries`'s `tagSlugs` field, keeping the bundle footprint minimal.

```text
plugins/tags/
├── rin-plugin.json
└── src/
    ├── server.ts                  # Server plugin entry, 7 event listeners & lazy /v1/tags route
    ├── server/
    │   ├── routes.ts              # GET /v1/tags endpoint with locale-aware post counting
    │   └── contributors.ts        # tagsEntriesContributor & tagsEntryContributor (FastBatchContributor)
    ├── migrations.ts              # 0001_init_tags.sql
    └── ssr.tsx                    # /tags & /tags/:slug pages, nav item & entries/entry batch extensions
```

## Manifest & Capabilities

| Manifest Field | Value |
| :--- | :--- |
| `id` | `tags` |
| `defaultEnabled` / `locked` | `true` / `false` |
| `ownedTables` | `["tags", "entry_tags"]` |
| Entrypoints | `server: ./src/server.ts`, `ssr: ./src/ssr.tsx`, `migrations: ./src/migrations.ts` (no `admin` or `islands`) |
| `serverCapabilities.routes` | `["/v1/tags"]` |
| `serverCapabilities.publicReadRoutes` | `["/v1/tags"]` |
| `serverCapabilities.events` | `["entry:write-batch", "entry:hydrate-batch", "entry:hydrate-batch-plan", "public:entries-contributors", "public:entry-contributors", "entries:filter", "sitemap:urls"]` |
| Server DI `inject` | `["db", "router"]` |
| SSR DI `inject` | Required: `["ssr"]`; Optional: `["ssrMedia"]` |

## HTTP API & MCP Tools

### HTTP API

| Method | Path | Auth / Permission | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/tags` | Public | Lists tags attached to published listed posts with counts (`{ items: TagDTO[] }`). Accepts optional `?locale=` and respects `i18n.config.showUntranslatedInList` / `defaultLocale`. Cached with `public, max-age=15, s-maxage=60, stale-while-revalidate=300` |

When `tags` is enabled, `entries` routes automatically gain tag support:
- `GET /api/v1/entries?tag=<slug>` — filter public posts by tag slug.
- `GET /api/v1/admin/entries?tag=<slug>` — filter admin entries by tag slug (via `entries:filter`).
- `POST /api/v1/admin/entries` & `PUT /api/v1/admin/entries/:id` — persist `tagSlugs: string[]` atomically.

### MCP Tools

`tags` does not register separate MCP tools; MCP agents read and write tags via the `tagSlugs` field on `entries`'s `create_entry` and `update_entry` tools.

## Database Tables & Migrations

Migration file: `src/migrations.ts` (`0001_init_tags.sql`). Purging `tags` automatically drops `tags` and `entry_tags`.

### `tags`

| Column | Type & Constraints | Description |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Tag ID |
| `slug` | `TEXT NOT NULL` (unique index `tags_slug_unique`) | Normalized URL slug |
| `name` | `TEXT NOT NULL` | Display name |
| `created_at` | `TEXT NOT NULL` | Creation timestamp |

### `entry_tags`

| Column | Type & Constraints | Description |
| :--- | :--- | :--- |
| `entry_id` | `INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE` | Entry ID |
| `tag_id` | `INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE` | Tag ID (composite PK `(entry_id, tag_id)`) |
| `created_at` | `TEXT NOT NULL` | Association timestamp |

Index: `entry_tags_tag_idx (tag_id, entry_id)`.

## SSR Pages, Batch Extensions & Theme Contract

- **Nav item**: `/tags` (`order: 10`, label key `nav.tags`).
- **SSR batch extensions**:
  - `ssr.extendPageBatch("entries", ...)`: injects tag filter `WHERE` SQL and `matchedTag` lookup when `tagSlug` is provided, and loads `state.tagsByEntry` in 80-ID chunks.
  - `ssr.extendPageBatch("entry", ...)`: queries `state.entryTags` inside the single-entry batch using `subQuery` and `bindArgs`.
- **SSR pages**:
  - `tags-index` (`/tags`): queries tag counts and delegates to `theme.pages.Tags({ model: { site, tags }, slots, render })`, falling back to a default `theme.Layout` view if the theme omits `Tags`.
  - `tag-detail` (`/tags/:slug`): runs `fetchPublishedEntriesBatchFast` with `tagsEntriesContributor` and optional `ssrMedia.fetchVariants`; returns `null` (404) if the tag has no listed posts; delegates to `theme.pages.TagDetail` with a fallback view.

## Extension Points & Code Examples

### Example 1: Follow `tags`'s `FastBatchContributor` pattern for custom taxonomies

```ts
import type { FastBatchContributor } from "@openrin/blog-core/fast-reader";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";

const categoryEntriesContributor: FastBatchContributor = {
  buildStatements(session, ctx) {
    const ids = ctx.entryIds ?? [];
    if (ids.length === 0) return [];
    const placeholders = ids.map(() => "?").join(", ");
    return [
      session
        .prepare(`SELECT entry_id, category_slug FROM entry_categories WHERE entry_id IN (${placeholders})`)
        .bind(...ids),
    ];
  },
  parseResults(results, offset, state) {
    const rows = (results[offset]?.results ?? []) as Array<{ entry_id: number; category_slug: string }>;
    (state as Record<string, unknown>).categoryByEntry = new Map(
      rows.map((r) => [r.entry_id, r.category_slug]),
    );
    return 1;
  },
};

export default defineServerPlugin({
  id: "categories",
  name: "Categories",
  apply(ctx) {
    ctx.on("public:entries-contributors", (list) => [...list, categoryEntriesContributor]);
  },
});
```

### Example 2: Customize the tag directory page in a theme

```tsx
/** @jsxImportSource @openrin/jsx */
import type { RinTheme } from "@openrin/theme-sdk";

export const theme: RinTheme = {
  // ...Layout and other pages
  pages: {
    Tags({ model, render, slots }) {
      const Layout = theme.Layout;
      return (
        <Layout site={model.site} render={render} headerActions={slots.headerActions} title="Tags">
          <ul>
            {model.tags.map((tag) => (
              <li key={tag.slug}>
                <a href={`/tags/${tag.slug}`}>#{tag.name} ({tag.count ?? 0})</a>
              </li>
            ))}
          </ul>
        </Layout>
      );
    },
  },
};
```
