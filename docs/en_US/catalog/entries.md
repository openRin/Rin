# Entries & Pages

`entries` is Rin's locked core content plugin, managing the full lifecycle of multilingual posts (while remaining backward-compatible with legacy `type='page'` routes at `/:slug`), password protection, async rendering, feeds, and AI translation.

**Plugin ID**: `entries` · **Default**: Yes (locked, cannot be disabled) · **Admin Entry**: Entries · **Optional Bindings**: `ai`, `TASK_QUEUE`

- **Multilingual & async compilation**: Atomic D1 batch writes paired with Cloudflare Queue HTML compilation and sanitization (syntax highlighting, KaTeX, Mermaid, lightbox).
- **Post password protection**: Optional per-post password and hint with a flash-free unlock island, rate limiting, and author/admin auto-unlock.
- **Pin ordering & scheduled publishing**: `pinned_at` orders multiple pinned entries cleanly, and future `published_at` timestamps schedule public visibility.
- **Feeds & SEO**: Serves `/rss.xml`, `/atom.xml`, `/feed.json`, and `/sitemap.xml` (`hreflang` emitted only for multi-locale entries, with `/sitemap.xsl` for readable browser rendering; protected posts emit a placeholder message only).
- **AI translation**: Real-time and batch translation powered by Workers AI or OpenAI-compatible APIs configured under **Settings → AI**.


## Screenshots

![Entry editor with split Markdown preview and locale switcher](/screenshots/admin-editor.webp)

![Public article reading view](/screenshots/article-reading.webp)

## Using in Admin & Key Behaviors

1. **Writing & bulk actions**: Manage posts under **Admin → Entries**, sort by recently updated (default), created date, or published date (pinned entries always stay first), and run bulk publish, unpublish, pin/unpin, or delete. Specify, edit, or clear a custom publish time in **Post Settings** (future timestamps hide the entry from public pages until that time passes). Top navigation links are decoupled and configured under **Settings → Navigation**.
2. **Password-protected posts**: Set `password` (stored as a `scrypt` hash) and optional `passwordHint` in the entry settings dialog.
   - Public visitors only see the hint and password form—protected HTML is never leaked in SSR output.
   - Submitting unlocks via `POST /api/v1/entries/:slug/unlock` (rate-limited to 10 attempts / 60s per IP and slug). Authors and admins auto-unlock when signed in.
3. **Upgrade older rendered HTML & optional auto-cover**: After renderer updates, scan and batch-rerender outdated translations (`stale-renders/rerender`) under **Settings → Display & Reading**. You can also enable **Auto-use first content image as cover** (`autoCoverFromContent`, default `false`) there so saving a post without a cover image fills it from the first safe image in the body (clearing an existing cover manually is respected, and archive imports remain unaffected per `#615`).
4. **Raw HTML mode (admin-only)**: By default all posts and pages run through strict HTML/CSS sanitization (allowing safe `<style>` blocks while stripping `<script>`, `on*`, and untrusted form tags). Site administrators can explicitly enable `allowRawHtml` per entry or batch-toggle it from the entries list multi-select bar under **More** (with a confirmation prompt when enabling and automatic background recompilation of all translations) to render fully trusted HTML/CSS/JS verbatim (the editor preview runs inside an isolated `sandbox="allow-scripts allow-forms"` iframe without `allow-same-origin`, syndication feeds remain sanitized, non-admins cannot enable/edit/restore raw HTML entries, and importers always leave it off). For interactive diagrams, prefer fenced ```` ```html live ```` widgets.
5. **Notifications**: Publishing a draft emits `entry.published` (4 built-in locale templates).

<details>
<summary>Developer Reference (HTTP API, MCP, Migrations & Events)</summary>

### Architecture & Capabilities

- `ownedTables`: `["entries", "entry_translations"]`
- Entrypoints: `server`, `migrations`, `ssr`, `admin`, `styles`, `islands: { EntryAdminActions, entry-unlock }`
- Queue tasks: `entries:compile-translation` (compiles & sanitizes HTML; uses `useStoredHtml: true` above `96,000` bytes), `ai-translate-entry`
- `entry-unlock` island: Binds `submit` synchronously before any `await` and omits `name="password"` to prevent pre-hydration GET leaks; dispatches `rin:prose-unlocked` after unlock.
- User deletion guard: Listens to `user:before-delete` to block deleting authors who still own entries.
- Settings section: `id: "ai"` (`ai.config`, `apiKey` masked automatically).

### HTTP API

| Method | Path | Auth / Permission | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/entries` | Public | Paginated public list (`type`, `tag`, `locale`, `limit` default 20 / max 50, `offset`) |
| `GET` | `/api/v1/entries/:slug` | Public | Fetch single entry; protected posts return hint and unlock placeholder only |
| `POST` | `/api/v1/entries/:slug/unlock` | Public (10 / 60s limit) | Verify `password` (or author/admin `autoUnlock`); sets `setCacheScope(c, "none")` + `skipD1Bookmark(c)` |
| `GET` | `/rss.xml`, `/atom.xml`, `/feed.json`, `/sitemap.xml`, `/sitemap.xsl` | Public | Mounted via `metaExtraRoutes` in `worker-hooks.ts` (feeds support locale prefixes) |
| `GET` | `/api/v1/admin/entries` | `entries:manage:own` / `any` | Admin list with `type`, `status`, `sort` (`updated` default / `created` / `published`), and plugin `entries:filter` support |
| `GET` | `/api/v1/admin/entries/:id` | Author or `entries:manage:any` | Fetch entry and all translations (`includeRenderedHtml=0` omits HTML) |
| `POST` | `/api/v1/admin/entries` | `entries:manage:own` | Create entry (supports `password`/`passwordHint`), enqueue compilation |
| `PUT` | `/api/v1/admin/entries/:id` | Author or `entries:manage:any` | Full update (skips unchanged compilation; emits `entry:before-update` & `entry:write-batch`) |
| `PATCH` | `/api/v1/admin/entries/:id` | Author or `entries:manage:any` | Quick-toggle `pinned` (updates `pinned_at`) or `listed` |
| `DELETE` | `/api/v1/admin/entries/:id` | Author or `entries:manage:any` | Delete entry, emit `media:sync-references` & `entry:after-delete` |
| `POST` | `/api/v1/admin/entries/batch` | `entries:manage:own` / `any` | Bulk `publish`, `unpublish`, `pin`, `unpin`, `enableRawHtml`, `disableRawHtml`, `delete` (raw HTML actions are admin-only and recompile translations via Queue) |
| `GET` / `POST` | `/api/v1/admin/entries/stale-renders`, `/rerender` | `entries:manage:own` / `any` | List and batch-rerender outdated translations (default 10, range 1..25) |
| `POST` | `/api/v1/admin/entries/:id/ai-summary` | Author or `entries:manage:any` | Trigger AI summary (queued `ai-summary` or sync `ai-summary:generate`) |
| `GET` / `POST` | `/api/v1/admin/entries/translate-batch*` | `entries:manage:own` / `any` | Batch AI translation (Queue or browser-stepped) status & cancel |
| `POST` | `/api/v1/admin/ai/translate` | `admin` / `author` | On-demand Markdown/text translation |

### MCP Tools

| Tool | Mutating | Permission | Description |
| :--- | :---: | :--- | :--- |
| `list_entries` | No | `entries:manage:own` / `any` | Paginated listing (supports `sort`: `updated`/`created`/`published`, max `limit: 100`) |
| `get_entry` | No | `entries:manage:own` / `any` | Fetch entry by ID; optional `renderedHtml`/`toc` |
| `create_entry` | Yes | `entries:manage:own` / `any` | Create with full `translations` or shorthand `title` + `contentMd` |
| `update_entry` | Yes | `entries:manage:own` / `any` | Merge-update fields or translations |
| `delete_entry` | Yes | `entries:manage:own` / `any` | Delete entry by ID |

### Migrations (`src/migrations.ts`)

- `0001_init_entries.sql`: Creates `entries`, `entry_translations`, and initial indexes.
- `0002_entry_password.sql`: Adds `password_hash` and `password_hint` to `entries`.
- `0003_entry_pinned_at.sql`: Adds `pinned_at` to `entries` and backfills pinned rows.
- `0004_entries_perf_indexes.sql`: Replaces legacy indexes with covering/partial indexes and adds view `v_public_listed_entries`:
  - `entries_public_feed_idx`: `(type, pinned DESC, pinned_at DESC, published_at DESC, id DESC) WHERE status = 'published' AND listed = 1`
  - `entries_admin_order_idx`: `(pinned DESC, pinned_at DESC, updated_at DESC, id DESC)`
  - `entries_admin_type_status_order_idx`: `(type, status, pinned DESC, pinned_at DESC, updated_at DESC, id DESC)`
  - `entry_translations_entry_order_idx`: `(entry_id, sort_order, id, locale)`
- `0005_entry_embeds.sql`: Creates `entry_embeds` lookup table.
- `0006_entry_raw_html.sql`: Adds `allow_raw_html` to `entries` (default `0`).

### SSR & Lifecycle Events (`@openrin/blog-core/events`)

- SSR pages: `entries:home` (`/`, `/page/:page`), `entries:archive` (`/archive`), `entries:detail` (`/post/:slug`, `/:slug`, priority `-100`); Live Fragment: `site:stats` (`maxAge: 30`).
- Editor slots: `editor:header-actions` (e.g. `revisions`, receives `entryId`, `locale`, `reloadEntry`, `pluginMeta`, `setPluginMeta`, etc.), `editor:actions` (e.g. `ai-summary`), `editor:meta` (receives `entryId`, `slug`, `type`, `status`, `tagsText`, `categoryId`, `currentTranslation`, `pluginMeta`, `setPluginMeta`; `pluginMeta` state lives in the editor page so closing the dialog preserves unsaved values).
- `pluginMeta` pass-through: `UpsertEntrySchema` accepts an optional `pluginMeta` map (max `32` keys, max nesting depth `16`, max `64 KB` serialized JSON, recursively forbids prototype-pollution keys) and forwards it to `entry:write-batch`, `entry:after-create`, and `entry:after-update` (pass `null` rather than `undefined` when explicitly clearing the last server-side key); `EntrySummaryDTO` / `EntryDetailDTO` expose public plugin metadata set via `setEntryPluginMeta` (automatically omitted on password-protected entries).

| Event | Mode | Description |
| :--- | :--- | :--- |
| `entries:filter` | `serial` | Append SQL `WHERE` conditions to admin listing |
| `entry:before-update` | `serial` | Runs before update (provides `previousTranslations` / `nextTranslations` and `statements` for `revisions`) |
| `entry:write-batch` | `serial` | Append related writes to the same `db.batch()`. Updates include `previousCategoryId` when known, alongside `body` and optional `pluginMeta`. |
| `entry:hydrate-batch-plan` | `serial` | Batch-load extra fields for admin list/detail (may populate `pluginMeta`) |
| `public:entries-contributors` / `public:entry-contributors` | `waterfall` | Append `FastBatchContributor` instances to public queries |
| `entry:after-create` / `entry:after-update` / `entry:after-delete` | `parallel` | Post-mutation side-effect hooks |
| `entry:after-publish` | `parallel` | Fired on first publish or draft→published transition |
| `entry:after-batch` | `parallel` | Fired after bulk actions (`{ db, action, entryIds }`) |

</details>
