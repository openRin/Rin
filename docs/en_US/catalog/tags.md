# Tags

`tags` adds article tagging, a public tag cloud (`/tags`), tag archive pages (`/tags/:slug`), and tag filtering across public and admin views.

**Plugin ID**: `tags` · **Default**: Yes · **Admin Entry**: None (inline inside the entry editor) · **Optional Bindings**: None

- **Zero extra admin overhead**: Add or remove tags directly inside the entry editor—tags are created and linked automatically on save.
- **Public & locale-aware counts**: `/api/v1/tags` counts only published, listed entries and respects your multilingual fallback settings.
- **Single-batch loading**: Uses `FastBatchContributor` and `ssr.extendPageBatch` to hydrate tags inside the same D1 batch as entry queries.


## Screenshots

![Public /tags cloud page with post counts](/screenshots/plugin-tags-public.webp)

## Using in Admin & Key Behaviors

1. **Tagging entries**: Enter tags in the entry settings dialog (supports Unicode names including CJK; automatically slugified).
2. **Filtering**: Both admin entry lists and the public entries API accept `?tag=<slug>`.
3. **Public pages**: Registers `/tags` in navigation and `/tags/:slug` archive pages. Tags with no published listed posts are hidden from the public tag cloud.

<details>
<summary>Developer Reference (API, Tables & Theme Contract)</summary>

### Capabilities & Entrypoints

- Entrypoints: `server: ./src/server.ts`, `ssr: ./src/ssr.tsx`, `migrations: ./src/migrations.ts` (no `admin` / `islands`)
- `ownedTables`: `["tags", "entry_tags"]`
- Events: `entry:write-batch`, `entry:hydrate-batch`, `entry:hydrate-batch-plan`, `public:entries-contributors`, `public:entry-contributors`, `entries:filter`, `sitemap:urls`
- MCP: No standalone tools; pass `tagSlugs` to `entries`' `create_entry` / `update_entry`.

### HTTP API

| Method | Path | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/tags` | Public | Returns `{ items: TagDTO[] }`; optional `?locale=`; `Cache-Control: public, max-age=15, s-maxage=60, stale-while-revalidate=300` |

When enabled, `entries` automatically supports `GET /api/v1/entries?tag=<slug>`, `GET /api/v1/admin/entries?tag=<slug>`, and `tagSlugs: string[]` on `POST/PUT /api/v1/admin/entries`.

### Database Tables (`0001_init_tags.sql`)

- `tags`: `id`, `slug` (unique `tags_slug_unique`), `name`, `created_at`.
- `entry_tags`: composite PK `(entry_id, tag_id)` with cascade delete; index `entry_tags_tag_idx (tag_id, entry_id)`.

### SSR & Theme Contract

- Nav item: `/tags` (`order: 10`, key `nav.tags`).
- Pages: `tags-index` (`/tags`) renders `theme.pages.Tags` and `tag-detail` (`/tags/:slug`) renders `theme.pages.TagDetail`, falling back to `theme.Layout` if unimplemented. See [Theme Development](../plugins/theme-development.md).
- Page batch: `ssr.extendPageBatch("entries")` chunks `state.tagsByEntry` by 80; `extendPageBatch("entry")` hydrates `state.entryTags` in the same batch.

</details>
