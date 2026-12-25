# Moments

`moments` is a lightweight microblog stream for short thoughts, multilingual notes, and image snapshots.

**Plugin ID**: `moments` · **Default**: Yes · **Admin Entry**: Moments · **Optional Bindings**: `TASK_QUEUE` (async recompile)

- **Wide Markdown editor**: Dedicated create/edit workspace with multilingual translation tabs and image attachments.
- **Single-table simplicity**: Stores primary content, media URLs, and translations in one table for single-query timelines.
- **Safe HTML & responsive media**: Sanitizes HTML via `sanitizeRenderedHtml` and integrates with `media` for variants and reference tracking.


## Screenshots

![Public /moments feed with embedded images](/screenshots/plugin-moments-public.webp)

![Admin moments management list](/screenshots/plugin-moments-admin.webp)

## Using in Admin

1. Open **Admin → Moments** and click **New Moment** to launch the wide editor.
2. Write Markdown, attach images, and optionally add translations under locale tabs.
3. Saving automatically refreshes the cache epoch and updates `/moments` and `sitemap.xml`.
4. Bulk delete is available from the moments list (users without `moments:manage:any` can only delete their own items).

<details>
<summary>Developer Reference (API, MCP, Queue & Table)</summary>

### Capabilities & Entrypoints

- Entrypoints: `server: ./src/server.ts`, `ssr: ./src/ssr.tsx`, `admin: ./src/admin.ts`, `migrations: ./src/migrations.ts` (no `islands`)
- `ownedTables`: `["moments"]`
- Queue tasks: `moments:compile` (recompiles primary content and all translations for `{ momentId }`), `moments:rerender-stale` (recompiles outdated `render_version` moments and translations in batches)
- Cache scope: `cacheScopeMiddleware("moments")`; mutations return `cacheEpoch`
- Events: `sitemap:urls` (`/moments`), `media:sync-references` (`refKind: "moment"`), `admin:cache-notices` (surfaces outdated-moment re-render notices)

### HTTP API

| Method | Path | Auth / Permission | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/moments` | Public | Paginated timeline (`limit` default 20 / max 50, `offset`, `locale`) |
| `GET` | `/api/v1/moments/:id` | Public | Single moment detail |
| `POST` | `/api/v1/moments` | `moments:manage:own` / `any` | Create moment, sanitize HTML/media/translations, sync refs |
| `POST` | `/api/v1/moments/batch` | `moments:manage:own` / `any` | Bulk delete moments |
| `PATCH` | `/api/v1/moments/:id` | Author or `moments:manage:any` | Update content, media, and translations |
| `DELETE` | `/api/v1/moments/:id` | Author or `moments:manage:any` | Delete moment and clean `media_references` |
| `GET` | `/api/v1/admin/moments/stale-renders` | `moments:manage:own` / `any` | List or count moments rendered below the current `RENDER_VERSION` |
| `POST` | `/api/v1/admin/moments/stale-renders/rerender` | `moments:manage:own` / `any` | Re-render outdated moments in batches (supports `?background=1` via Queue) |

### MCP Tools

| Tool | Mutating | Permission | Description |
| :--- | :---: | :--- | :--- |
| `list_moments` | No | Public | Paginated listing (max `limit: 50`) |
| `create_moment` | Yes | `moments:manage:own` / `any` | Create a new moment |
| `update_moment` | Yes | `moments:manage:own` / `any` | Update moment content |
| `delete_moment` | Yes | `moments:manage:own` / `any` | Delete by ID |

### Database Table (`0001_init_moments.sql` – `0003_moment_render_version.sql` / `0018_moment_render_version.sql`)

- `moments`: `id`, `author_id` (cascade delete), `content_md`, `rendered_html`, `media_json`, `translations_json`, `render_version` (default `0`, tracks Markdown render engine version), `created_at`, `updated_at`.
- Indexes: `moments_created_at_idx (created_at)`, `moments_author_id_idx (author_id)`, `moments_render_version_idx (render_version, id)`.

### SSR & Admin Routes

- Public nav: `/moments` (`order: 20`); fetches the latest 50 moments and enables prose enhancers via `needsEnhancer`. See [Theme Development](../plugins/theme-development.md) to customize `theme.pages.Moments`.
- Admin routes: `/moments` (list), `/moments/new` (wide create), `/moments/:id` (edit).

</details>
