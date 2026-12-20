# Post Revisions

`revisions` automatically captures a snapshot before every post edit, letting authors compare line-by-line diffs and roll back safely inside the editor.

**Plugin ID**: `revisions` · **Default**: Disabled (opt-in) · **Admin Entry**: Entry editor header action · **Optional Bindings**: `TASK_QUEUE` (recompiles HTML after restore)

- **Automatic snapshots**: Captures the previous title, summary, and Markdown whenever an entry is updated (keeps the latest **20** revisions per locale).
- **Line-level diff viewer**: Built-in lightweight LCS diff engine (`diff-lines.ts`) highlights added, removed, and unchanged lines.
- **Lossless rollback**: Before restoring any historical snapshot, the current live content is saved as a `before-restore` revision so nothing is ever lost.
- **Zero overhead when off**: No table is created and no button appears in the editor until you enable the plugin.


## Screenshots

![Entry editor where the revision history trigger mounts when enabled](/screenshots/admin-editor.webp)

## Enable & Use

1. Go to **Admin → Modules** and enable **Post Revisions (`revisions`)**.
2. Open any existing entry in the editor and click **Revisions** in the editor header (`editor:header-actions`).
3. Pick a snapshot from the list to inspect the line diff against the current editor content.
4. Click **Restore this version** and confirm:
   - The current saved content is backed up as a `before-restore` snapshot first.
   - The selected revision is written back to `entry_translations`, `entries:compile-translation` is enqueued to re-render HTML, and the cache epoch advances.
5. Delete outdated snapshots individually right from the dialog when no longer needed.

> Very long posts: When the combined diff exceeds `4000` lines or `500,000` DP matrix cells, the viewer falls back to a coarse block diff (`truncated: true`) to keep the browser responsive.

<details>
<summary>Developer Reference (API, Hooks & Database Schema)</summary>

### Capabilities & Entrypoints

- Entrypoints: `server: ./src/server.ts`, `admin: ./src/admin.ts`, `migrations: ./src/migrations/index.ts`
- `ownedTables`: `["entry_revisions"]`
- Event hook: `entry:before-update` (appends snapshot insert and pruning statements into `entries`' atomic `db.batch()`)
- Admin slot: `editor:header-actions` (`id: "revisions:trigger"`, `order: 30`)
- Retention cap: `MAX_REVISIONS_PER_LOCALE = 20`

### HTTP API

All routes mount under `/api/v1/admin/entries`, require authentication plus entry ownership (`canManageEntry`), and apply `setCacheScope(c, "none")` (except restoring a published entry, which emits its entry cache scope):

| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/v1/admin/entries/:id/revisions` | List revision summaries for an entry; optional `?locale=` filter |
| `GET` | `/api/v1/admin/entries/:id/revisions/:revId` | Fetch full `title`, `summary`, `contentMd`, and metadata for one revision |
| `POST` | `/api/v1/admin/entries/:id/revisions/:revId/restore` | Save `before-restore` backup, restore translation, bump cache epoch, enqueue `entries:compile-translation`, and emit `entry:after-update` |
| `DELETE` | `/api/v1/admin/entries/:id/revisions/:revId` | Delete a single revision |

### Migrations (`src/migrations/index.ts`)

- `0001_init_revisions.sql`: Creates `entry_revisions` and `idx_entry_revisions_entry_locale_created (entry_id, locale, created_at DESC, id DESC)`.
- `0002_revisions_entry_created_idx.sql`: Adds `idx_entry_revisions_entry_created (entry_id, created_at DESC, id DESC)` for fast cross-locale listings.

| Column | Type & Constraints | Description |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Revision ID |
| `entry_id` | `INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE` | Parent entry ID |
| `locale` | `TEXT NOT NULL` | Locale tag |
| `title` / `summary` / `content_md` | `TEXT` | Snapshot title, summary, and Markdown source |
| `author_id` | `INTEGER` | User ID that triggered the edit or restore |
| `reason` | `TEXT NOT NULL DEFAULT 'save'` | Origin: `save` or `before-restore` |
| `created_at` | `TEXT NOT NULL` | ISO-8601 UTC timestamp |

</details>
