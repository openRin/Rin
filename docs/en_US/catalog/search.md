# Full-Text Search

`search` delivers fast, zero-external-service full-text search powered by Cloudflare D1 FTS5, with automatic `LIKE` substring fallback for CJK queries.

**Plugin ID**: `search` · **Default**: Yes · **Admin Entry**: None (indexed automatically) · **Optional Bindings**: `rateLimiter`, `TASK_QUEUE`

- **Automatic indexing**: Syncs `entries_fts` on entry create, update, delete, and bulk actions; batches over **40** entries fan out through Queue.
- **FTS5 + CJK fallback**: Ranks results with `bm25()` and snippet highlights, falling back cleanly to `LIKE` when FTS5 returns zero hits.
- **Paginated `/search` page**: Displays **20** results per page with 280ms input debouncing and race-condition guards.
- **Locale deduplication**: Keeps the visitor's preferred translation when multiple locales of the same entry match.


## Screenshots

![Public /search full-text search results across locales](/screenshots/plugin-search-public.webp)

## Using `/search` & Indexed Scope

- Visitors reach search from the navbar at `/search` (also supports direct links like `/search?q=keyword`, included in `queryParamCacheRoutes`).
- **Scope**: Published, listed entries (title, summary, and plain-text body). Drafts, unlisted posts, and moments are excluded.
- Zero configuration required—enabling the plugin maintains the index automatically.

<details>
<summary>Developer Reference (API, MCP, Queue & DI Service)</summary>

### Capabilities & Entrypoints

- Entrypoints: `server: ./src/server.ts`, `ssr: ./src/ssr.tsx`, `styles: ./src/styles.less`, `migrations: ./src/migrations.ts`, `islands: { Search: ./src/island.ts }`
- `ownedTables`: `["entries_fts"]`
- Events: `entry:after-create`, `entry:after-update`, `entry:after-delete`, `entry:after-batch`
- Queue task: `search:sync-fts-batch` (triggered when `entry:after-batch` affects `> 40` entries and `TASK_QUEUE` is bound, chunked at `40` IDs per task)
- DI service: Provides `search` (`{ search(query, { locale, limit }) }`) for zero-HTTP in-process queries.

### HTTP API & MCP

| Kind | Path / Tool | Auth / Limit | Description |
| :--- | :--- | :--- | :--- |
| HTTP | `GET /api/v1/search` | Public (60 / 60s) | Params: `q`, `locale`, `limit` (default 20, max 50), `offset`; returns `{ query, items, total }` |
| MCP | `search_entries` | Public read-only | Params: `q`, `locale`, `limit` (max 50), `offset` |

### Virtual Table (`0001_init_search.sql`)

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

### SSR & Island

- Nav item: `/search` (`order: 80`, key `nav.search`).
- `/search` passes the `Search` island (`locale`, `defaultLocale`, `initialQuery`) as `slots.searchIsland` to `theme.pages.Search`.
- Client debounces `280ms` and tracks `requestSeq` to discard stale responses.

</details>
