# Moments

`moments` provides Rin's lightweight short-form status stream (microblog), supporting Markdown rendering, multilingual moment translations, image attachments with responsive variants, and a dedicated Admin editor workflow.

## Architecture Overview

1. **Compact single-table multilingual model**: Each moment stores its primary Markdown/HTML, image URL array (`media_json`), and per-locale translation map (`translations_json`) in a single `moments` table, enabling fast single-query timeline reads and localization.
2. **Safe rendering & conditional client enhancement**: Writes sanitize client-supplied HTML via `sanitizeRenderedHtml` (or compile via `renderMarkdownEdgeFallback`), enforce media URL allowlists (`/blob/` or `http(s)://`), and register a `moments:compile` Queue task for async recompilation. During SSR, `needsEnhancer()` inspects moments for code blocks, math, Mermaid, or images and enables the prose enhancer only when needed.
3. **Media & Sitemap integration**: Emits `media:sync-references` (`refKind: "moment"`) on create/update/delete, optionally consumes `ssrMedia.fetchVariants` in SSR, and contributes `/moments` to `sitemap:urls`.

```text
plugins/moments/
├── rin-plugin.json
└── src/
    ├── server.ts                  # Server entry, sitemap:urls, moments:compile Queue task & MCP registration
    ├── server/
    │   ├── moments.ts             # /v1/moments public read & authenticated write routes (including /batch)
    │   ├── moments-helpers.ts     # HTML compile/sanitize, media URL validation, translation sanitizer & RBAC
    │   ├── fast-reader.ts         # fetchMomentsPageFast reader & locale projection
    │   └── mcp-tools.ts           # 4 MCP tools
    ├── migrations.ts              # 0001_init_moments.sql
    ├── ssr.tsx                    # /moments SSR page, nav item & needsEnhancer check
    ├── admin.ts                   # /moments, /moments/new, /moments/:id routes & nav item
    └── admin/                     # MomentsPage, MomentEditorPage, use-moment-editor, api & styles
```

## Manifest & Capabilities

| Manifest Field | Value |
| :--- | :--- |
| `id` | `moments` |
| `defaultEnabled` / `locked` | `true` / `false` |
| `ownedTables` | `["moments"]` |
| Entrypoints | `server: ./src/server.ts`, `ssr: ./src/ssr.tsx`, `admin: ./src/admin.ts`, `migrations: ./src/migrations.ts` (no `islands`) |
| `serverCapabilities.routes` | `["/v1/moments"]` |
| `serverCapabilities.publicReadRoutes` | `["/v1/moments"]` |
| `serverCapabilities.events` | `["sitemap:urls"]` |
| `serverCapabilities.services` | `["queue", "mcp"]` |
| Server DI `inject` | Required: `["router"]`; Optional: `["queue", "mcp"]` |
| SSR DI `inject` | Required: `["ssr"]`; Optional: `["ssrMedia"]` |
| Admin DI `inject` | `["admin"]` |

**Queue task & cache scope**:
- **Queue task**: `moments:compile` recompiles `content_md` and all `translations_json` entries for `{ momentId }` via `renderMarkdownEdgeFallback` and bumps the cache epoch.
- **Cache scope**: `/v1/moments` applies `cacheScopeMiddleware("moments")` and returns `cacheEpoch` on mutations.

## HTTP API & MCP Tools

### HTTP API

| Method | Path | Auth / Permission | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/moments` | Public | Paginated timeline; supports `limit` (default 20, max 50), `offset`, and optional `locale` |
| `GET` | `/api/v1/moments/:id` | Public | Fetch a single moment with author metadata, `media`, and `translations` |
| `POST` | `/api/v1/moments` | `moments:manage:own` / `any` | Create a moment, sanitize HTML/media/translations, and sync `media:sync-references` |
| `POST` | `/api/v1/moments/batch` | `moments:manage:own` / `any` | Bulk delete moments (restricted to own rows unless `moments:manage:any`) |
| `PATCH` | `/api/v1/moments/:id` | Owner or `moments:manage:any` | Update content, media URLs, and translations, then re-sync media references |
| `DELETE` | `/api/v1/moments/:id` | Owner or `moments:manage:any` | Delete a moment and clear its `media_references` |

### MCP Tools

| Tool Name | Mutating | Required Permission | Description |
| :--- | :---: | :--- | :--- |
| `list_moments` | No | Public | Paginated moments (max `limit: 50`); omits `renderedHtml`/`translations` by default unless `includeRenderedHtml`/`includeTranslations` is true; supports `locale` |
| `create_moment` | Yes | `moments:manage:own` / `any` | Publish a new moment (`contentMd`) |
| `update_moment` | Yes | `moments:manage:own` / `any` | Update an existing moment by ID |
| `delete_moment` | Yes | `moments:manage:own` / `any` | Delete a moment by ID |

## Database Tables & Migrations

Migration file: `src/migrations.ts` (`0001_init_moments.sql`). Purging `moments` automatically drops the `moments` table.

### `moments`

| Column | Type & Constraints | Description |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Moment ID |
| `author_id` | `INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE` | Author user ID |
| `content_md` / `rendered_html` | `TEXT NOT NULL` | Primary Markdown source and sanitized HTML |
| `media_json` | `TEXT DEFAULT '[]' NOT NULL` | JSON array of image attachment URLs |
| `translations_json` | `TEXT DEFAULT '{}' NOT NULL` | JSON map of locale → `{ contentMd, renderedHtml }` |
| `created_at` / `updated_at` | `TEXT NOT NULL` | ISO-8601 UTC timestamps |

Index: `moments_created_at_idx (created_at)`.

## SSR Page & Admin Extensions

- **SSR Nav item**: `/moments` (`order: 20`, label key `nav.moments`).
- **SSR Page (`moments`)**:
  - Matches `/moments`, loads up to 50 recent moments via `fetchMomentsPageFast` with optional `ssrMedia.fetchVariants`.
  - Implements `needsEnhancer(data, site)` to activate the client prose enhancer whenever images, `<pre>`, math, or Mermaid diagrams appear.
  - Renders `theme.pages.Moments({ model: { site, moments, total }, slots, render })`, falling back to `theme.Layout` with a `data-rin-prose-enhance` marker.
- **Admin (`src/admin.ts`)**:
  - Registers `/moments`, `/moments/new`, and `/moments/:id` routes.
  - Registers nav item `moments` (`section: "content", order: 20`).

## Extension Points & Code Examples

### Example 1: Trigger async moment recompilation via Queue

```ts
import { enqueueTask } from "@openrin/server/task-queue";

await enqueueTask(c.env, {
  type: "moments:compile",
  data: { momentId: 42 },
});
```

### Example 2: Custom Moments timeline page in a theme

```tsx
/** @jsxImportSource @openrin/jsx */
import { type RinTheme, raw } from "@openrin/theme-sdk";

export const theme: RinTheme = {
  // ...Layout and other pages
  pages: {
    Moments({ model, slots, render }) {
      const Layout = theme.Layout;
      return (
        <Layout site={model.site} render={render} headerActions={slots.headerActions} title="Moments">
          <div class="moments-timeline">
            {model.moments.map((m) => (
              <article key={m.id} class="moment-card">
                <header>{m.authorName} · {m.createdAt.slice(0, 10)}</header>
                <div>{raw(m.renderedHtml)}</div>
              </article>
            ))}
          </div>
        </Layout>
      );
    },
  },
};
```
