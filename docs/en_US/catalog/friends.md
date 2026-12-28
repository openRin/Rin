# Friends

`friends` manages your blogroll with a self-service application form (including an in-browser avatar cropper), drag-and-drop sorting, avatar localization & batch recompression, and scheduled reachability checks.

**Plugin ID**: `friends` · **Default**: Yes · **Admin Entry**: Friends · **Optional Bindings**: `turnstile`, `rateLimiter`, `TASK_QUEUE`

- **Self-service apply & avatar cropper**: `/friends` mounts an `idle`-hydrated modal supporting avatar URLs or local cropped uploads (≤ 2MB) protected by Turnstile.
- **Drag-and-drop reorder**: Cross-page drag sorting backed by Fractional Indexing (`rank_key`) for O(1) single-row updates.
- **Avatar localization & recompression**: Fetches external avatars safely into R2/S3 (SSRF-guarded) and batch-recompresses stored avatars.
- **Scheduled health checks**: Built-in `friends:health` Cron probes link reachability and tracks `healthy` / `unreachable`.


## Screenshots

![Public /friends links page with application entry](/screenshots/plugin-friends-public.webp)

![Admin friends cards with status badges and reachability check](/screenshots/plugin-friends-admin.webp)

## Using in Admin & Settings

1. **Approval & notice**: Under **Admin → Settings → Friends**, toggle **Auto-accept (`autoAccept`)** and edit the Markdown application notice (`friends.notice`, up to 10,000 chars).
2. **Moderation**: Filter by status and approve, reject, or delete individually or in bulk under **Admin → Friends**.
3. **Reorder**: Drag rows to adjust public display order (`POST /api/v1/admin/friends/reorder`).
4. **Avatar maintenance**:
   - **Localize avatars**: Safely downloads external avatars into your media library (already-local URLs are skipped) and protects them via live reference checks.
   - **Recompress avatars**: Batch-recompresses selected avatars (`202` async via Queue when bound, or browser fallback).
5. **Notifications**: New applications emit `friend.applied` with 4 built-in locale templates.

<details>
<summary>Developer Reference (API, MCP, Cron, Migrations & Resource)</summary>

### Capabilities & Entrypoints

- Entrypoints: `server`, `ssr`, `admin`, `migrations`, `islands: { FriendApply: ./src/island.ts }`
- `ownedTables`: `["friends"]`
- Cron & Queue: Cron `friends:health` (6 concurrent probes, up to 20 links); Queue `friends:recompress-avatars`
- Integrations: `requiresServices: ["turnstile"]`; contributes `sitemap:urls` and `analytics:overview-batch` (`pendingFriends`); registers declarative resource `friends/links` (`@openrin/edge-core/resources`)

### HTTP API

| Method | Path | Auth / Limit | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/friends` | Public | List approved friend links |
| `POST` | `/api/v1/friends/apply` | Public (15 / 60s) | Submit application (JSON or `multipart/form-data`, `avatarFile` ≤ 2MB, Turnstile) |
| `GET` / `POST` | `/api/v1/admin/friends` | `friends:manage` | Paginated listing (supports `status`) and create |
| `POST` | `/api/v1/admin/friends/reorder` | `friends:manage` | Fractional Index reorder (falls back to `sort_order` if `rank_key` missing) |
| `POST` | `/api/v1/admin/friends/check-health` | `friends:manage` | Trigger manual reachability probe (supports `afterId` / `limit` cursor batching across all approved links) |
| `POST` | `/api/v1/admin/friends/batch` | `friends:manage` | Bulk `approve` / `reject` / `delete` |
| `POST` | `/api/v1/admin/friends/localize-avatars` | `friends:manage` | 4-concurrent SSRF-safe external avatar localization |
| `POST` | `/api/v1/admin/friends/recompress-avatars` | `friends:manage` | Batch avatar recompression (`force`; returns `202` in Queue mode) |
| `PATCH` / `DELETE` | `/api/v1/admin/friends/:id` | `friends:manage` | Update or delete link (syncs media refs) |

### MCP Tools

| Tool | Mutating | Permission | Description |
| :--- | :---: | :--- | :--- |
| `list_friends` | No | `friends:manage` | Paginated list by optional `status` |
| `create_friend` | Yes | `friends:manage` | Create friend (`name`, `siteUrl`, `avatarUrl` required) |
| `update_friend` | Yes | `friends:manage` | Update fields or status |
| `delete_friend` | Yes | `friends:manage` | Delete by ID |

### Migrations (`src/migrations.ts`)

- `0001_init_friends.sql`: Creates `friends` table (`name`, `description`, `avatar_url`, `site_url`, `rss_url`, `user_id`, `status`, `health_status`, `last_checked_at`, `sort_order`, timestamps).
- `0002_friends_rank_key.sql`: Adds `rank_key TEXT NOT NULL DEFAULT ''` for Fractional Indexing.
- `0003_friends_perf_indexes.sql`: Rebuilds 5 indexes: `friends_status_display_order_idx`, `friends_rank_key_nonempty_idx`, `friends_status_health_idx`, `friends_avatar_url_idx`, `friends_user_id_idx`.

### SSR & Theme Contract

- Public nav: `/friends` (`order: 30`); `FriendApply` island mounts with `hydrate: "idle"` and passes through `slots.friendApply` to `theme.pages.Friends`. See [Theme Development](../plugins/theme-development.md).

</details>
