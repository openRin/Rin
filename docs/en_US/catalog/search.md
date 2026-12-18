# Full-Text Search

`search` powers multilingual full-text search over published entries using Cloudflare D1 FTS5 (`unicode61` tokenizer), automatic SQL `LIKE` substring fallback for CJK queries, a zero-Vue interactive search island, a public REST API, an MCP tool, and a `search` DI service.

## Architecture Overview

1. **Event-driven FTS5 index sync**: Listens to `entries`'s `entry:after-create`, `entry:after-update`, `entry:after-delete`, and `entry:after-batch` events to keep the `entries_fts` virtual table synchronized (unpublished or deleted entries are removed). When `entries`'s Queue compiler produces `plain_text`, it also backfills `entries_fts.plain_text`.
2. **FTS5 primary + `LIKE` fallback**:
   - `sanitizeFtsQuery()` strips unsafe FTS5 punctuation and boolean operators (`AND`, `OR`, `NOT`, `NEAR`), caps at 8 tokens, and turns each token into a `"<token>"*` prefix match.
   - Queries run `entries_fts MATCH ?` ordered by preferred locale first then `bm25(entries_fts)` with `snippet()` excerpts. If the sanitized query is empty, FTS5 yields 0 rows (common for CJK substring queries), or FTS5 throws, the route falls back to `LIKE ... ESCAPE '\'` over `entry_translations` (`title`, `summary`, `plain_text`) and deduplicates results by `entryId` keeping the preferred locale.
3. **Edge-cache compatible**: `worker-hooks.ts` configures `queryParamCacheRoutes: { "/search": ["q"] }` so `?q=` is included in PoP HTML cache keys.

```text
plugins/search/
├── rin.plugin.json
└── src/
    ├── server.ts            # Server entry, provides `search` DI service, syncs FTS5 on entry:after-*
    ├── server/
    │   ├── routes.ts        # GET /v1/search (60/60s rate limit, FTS5 + LIKE fallback, dedup & pagination)
    │   ├── fast-search.ts   # sanitizeFtsQuery, escapeLikePattern & searchEntriesFast
    │   └── mcp-tools.ts     # search_entries MCP tool
    ├── migrations.ts        # 0001_init_search.sql (FTS5 virtual table entries_fts)
    ├── ssr.tsx              # /search SSR page, nav item & Search island rendering
    └── island.ts            # Search island (280ms debounce, requestSeq guard, card rendering)
```

## Manifest & Capabilities

| Manifest Field | Value |
| :--- | :--- |
| `id` | `search` |
| `defaultEnabled` / `locked` | `true` / `false` |
| `ownedTables` | `["entries_fts"]` |
| Entrypoints | `server: ./src/server.ts`, `ssr: ./src/ssr.tsx`, `migrations: ./src/migrations.ts` (no `admin`) |
| `islands` | `{ "Search": "./src/island.ts" }` |
| `serverCapabilities.routes` | `["/v1/search"]` |
| `serverCapabilities.publicReadRoutes` | `["/v1/search"]` |
| `serverCapabilities.events` | `["entry:after-create", "entry:after-update", "entry:after-delete", "entry:after-batch"]` |
| `serverCapabilities.services` | `["mcp"]` |
| Server DI | `inject: { required: ["db", "router"], optional: ["mcp"] }`; provides `ctx.provide("search", { search })` |
| SSR DI `inject` | `["ssr"]` |

## HTTP API & MCP Tools

### HTTP API

| Method | Path | Auth / Permission | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/search` | Public (60 req / 60s rate limit) | Query params: `q`, optional `locale`, optional `limit` (default 20, max 50), `offset`. Returns `{ query, items: SearchHitDTO[], total }` |

### MCP Tools

| Tool Name | Mutating | Required Permission | Description |
| :--- | :---: | :--- | :--- |
| `search_entries` | No | Public (no special permission) | Full-text search across published entries by `q`, `locale`, `limit` (max 50), and `offset` |

## Database Tables & Migrations

Migration file: `src/migrations.ts` (`0001_init_search.sql`). Purging `search` automatically drops `entries_fts`.

### `entries_fts` (SQLite FTS5 Virtual Table)

```sql
CREATE VIRTUAL TABLE IF NOT EXISTS entries_fts USING fts5(
  entry_id UNINDEXED,
  locale UNINDEXED,
  title,
  summary,
  plain_text,
  tokenize='unicode61'
);
```

- `entry_id` and `locale` are `UNINDEXED` join keys linking back to `entries` and `entry_translations`.
- `title`, `summary`, and `plain_text` are full-text indexed and scored via `bm25(entries_fts)`.

## SSR Page, Island & Theme Contract

- **Nav item**: `/search` (`order: 80`, label key `nav.search`).
- **SSR page (`search`)**: matches `/search`, reads `initialQuery = url.searchParams.get("q") ?? ""`, renders the `Search` island with `{ locale, defaultLocale, initialQuery }`, and passes `slots.searchIsland` to `theme.pages.Search` (with a `theme.Layout` fallback).
- **Client Island (`Search` → `src/island.ts`)**:
  - Zero-Vue DOM implementation with a `280ms` input debounce and monotonic `requestSeq` guard to discard stale responses.
  - Automatically queries `/api/v1/search` on mount when `initialQuery` is non-empty and renders interactive result cards with localized entry URLs.

## Extension Points & Code Examples

`search` exposes a `search` DI service so other server plugins can perform in-process searches without making HTTP round-trips.

### Example 1: Optionally inject `search` in a server plugin (e.g. related posts)

```ts
import { defineServerPlugin } from "@openrin/plugin-kernel/server";

export default defineServerPlugin({
  id: "related-posts",
  name: "Related Posts",
  inject: { required: ["router"], optional: ["search"] },
  apply(ctx) {
    const router = ctx.require("router");

    ctx.inject(["search"], (sCtx) => {
      const searchSvc = sCtx.require("search");
      sCtx.onDispose(
        router.get("/v1/related", async (c) => {
          const keyword = c.req.query("q") ?? "";
          const hits = await searchSvc.search(keyword, { locale: "en", limit: 5 });
          return c.json({ items: hits });
        }),
      );
    });
  },
});
```

### Example 2: Customize the search page shell in a theme

```tsx
/** @jsxImportSource @openrin/jsx */
import type { RinTheme } from "@openrin/theme-sdk";

export const theme: RinTheme = {
  // ...Layout and other pages
  pages: {
    Search({ model, slots, render }) {
      const Layout = theme.Layout;
      return (
        <Layout site={model.site} render={render} headerActions={slots.headerActions} title="Search">
          <section class="custom-search-shell">{slots.searchIsland}</section>
        </Layout>
      );
    },
  },
};
```
