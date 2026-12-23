# Comments

`comments` provides nested guest and member discussions, per-entry moderation, email notifications, and a zero-Vue interactive island.

**Plugin ID**: `comments` · **Default**: Yes · **Admin Entry**: Comments · **Optional Bindings**: `turnstile`, `rateLimiter`

- **Static SSR + lightweight island**: Renders approved threads in SSR HTML; opens a desktop **Popover** or mobile **Drawer** only when replying or commenting.
- **Reader-friendly UX**: **Newest-first** by default with a persistent sort toggle, `#comment-<id>` scroll-and-highlight, guest profile memory, local drafts, and pending comment preview.
- **Spam protection & moderation**: Approval queue toggle, cooldown timer, 20 req / 60s rate limit, and Turnstile verification.
- **Smart notifications**: Distinguishes admin alerts from direct reader emails, with Gravatar and custom mirror support.


## Screenshots

![Public comment section with nested replies and author badges](/screenshots/plugin-comments-public.webp)

![Admin comment moderation list with status filters](/screenshots/plugin-comments-admin.webp)

## Settings & Notification Matrix

Configure all 6 options under **Admin → Settings → Comments** (`comments.config`):

| Setting | Default | Description |
| :--- | :--- | :--- |
| `requireApproval` | `false` | Hold new guest comments in `pending` moderation queue |
| `notifyOnReply` | `true` | Email the parent commenter when an approved reply arrives |
| `notifyOnApproval` | `true` | Email the author when a pending comment is approved |
| `cooldownSeconds` | `20` | Minimum seconds between guest submissions (`0`–`3600`; admins exempt) |
| `gravatarEnabled` | `true` | Generate Gravatar URLs for guest comments and notifications |
| `gravatarBaseUrl` | Default Gravatar | Custom Gravatar mirror base URL |

### Notification Matrix

All 5 events ship with 4-locale default templates, `#comment-<id>` anchors, and `avatarUrl`:

| Scenario | Admin Alert | Reader Email |
| :--- | :--- | :--- |
| Admin posts a top-level comment | None | None |
| Admin replies to a guest (public or admin) | None | `comment.replyNotice` (if `notifyOnReply` is on and parent has email) |
| Guest posts a top-level comment (auto-approved) | `comment.created` | None |
| Guest replies to another guest (auto-approved) | `comment.replied` | `comment.replyNotice` (skipped for self-replies or admin parents) |
| Guest submits a pending comment/reply | `comment.pending` | None until approved |
| Admin approves pending comment(s) | None | `comment.approvedNotice` (if enabled), plus `comment.replyNotice` if it is a reply |

<details>
<summary>Developer Reference (API, MCP, Island & Hooks)</summary>

### Capabilities & Entrypoints

- Entrypoints: `server`, `ssr`, `admin`, `styles`, `migrations`, `islands: { Comments: ./src/island.ts }`
- `ownedTables`: `["comments"]`
- Integrations: `requiresServices: ["turnstile"]`; contributes `pendingComments` to `analytics:overview-batch`; emits `comment:after-create` for `analytics-insights`.

### HTTP API

| Method | Path | Auth / Permission | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/comments?entryId=<id>` | Public | List approved comments for a visible entry |
| `POST` | `/api/v1/comments` | Public / Member (20 / 60s) | Submit comment/reply (`comment:before-create`, Turnstile, cooldown, media refs, notifications) |
| `GET` | `/api/v1/admin/comments/entries` | `comments:moderate` | Comment counts aggregated per entry |
| `GET` | `/api/v1/admin/comments` | `comments:moderate` | List comments (`status`, `entryId`, pagination default 20 / max 100) |
| `POST` | `/api/v1/admin/comments` | `comments:moderate` | Admin create/import (bypasses Turnstile) |
| `POST` | `/api/v1/admin/comments/batch` | `comments:moderate` | Bulk `approve` / `reject` / `delete` |
| `PATCH` | `/api/v1/admin/comments/:id` | `comments:moderate` | Update status, content, guest fields, or timestamp |
| `DELETE` | `/api/v1/admin/comments/:id` | `comments:moderate` | Delete comment (unlinks child `parent_id` and cleans media refs) |

### MCP Tools

| Tool | Mutating | Permission | Description |
| :--- | :---: | :--- | :--- |
| `list_comments` | No | `comments:moderate` | Paginated listing |
| `create_comment` | Yes | `comments:moderate` | Create/import comment (bypasses Turnstile) |
| `update_comment` | Yes | `comments:moderate` | Update content, status, or metadata |
| `moderate_comment` | Yes | `comments:moderate` | Set `pending` / `approved` / `rejected` |
| `delete_comment` | Yes | `comments:moderate` | Delete by ID |

### Database Table (`0001_init_comments.sql`)

- `comments`: `id`, `entry_id` (cascade delete), `user_id` (nullable), `parent_id`, `guest_name`, `guest_email`, `guest_website`, `content`, `status` (`pending`/`approved`/`rejected`), `created_at`, `updated_at`.
- Indexes: `comments_entry_status_idx (entry_id, status, created_at)`, `comments_created_at_idx (created_at DESC)`.

### SSR, Island & Hooks

- SSR: `extendPageBatch("entry")` loads approved comments; `entry:after-content` renders `StaticComments` (merging `comment.meta` and `extras.commentMetaById`, up to 8 plain-text metadata items via `appendCommentMetaExtras`) and mounts the `Comments` island.
- Island (`{ entryId, locale, turnstileSiteKey? }`): Desktop Popover (`comment-popover.ts`), mobile Drawer (`comment-drawer.ts`), sort toggle (`comment-sort.ts`, default `newest`), highlight scroll (`comment-highlight.ts`), saved guest profile, drafts, and local pending preview (`pending-storage.ts`); dispatches `rin:comment-appended` on the comments root whenever a comment node is appended.
- Admin slot: `comments:item-meta` (receives `{ comment }`) inside each moderation card footer alongside plain-text `comment.meta`.
- Hooks (`@openrin/blog-core/events`):
  - `comment:before-create` (`bail`, returns HTTP 403) and `comment:after-create` (`parallel`, emitted on both public `POST /v1/comments` and admin `POST /v1/admin/comments`; admin creation omits `pagePath` so analytics are not double-counted) receive a sanitized read-only `request: EventRequestContext` (strips `cookie`, `authorization`, `cf-access-*`, `x-api-key`, `x-rin-deploy-*`, `x-rin-internal-*`, `x-rin-auth-*`, `x-rin-secret-*`, etc.; prioritizes `user-agent`, `sec-ch-ua*`, `accept-language`, `referer`, `origin`; includes normalized `ip` and allowlisted `cf` fields). Any `comment.meta` added during `comment:after-create` is sanitized and returned in the `201` response (`pluginMeta` is stripped from public `201` responses).
  - `comments:hydrate-batch-plan` (`serial`): batch-hydrate `meta` / `pluginMeta` on `GET /v1/comments` and `GET /v1/admin/comments` (chunk `IN (...)` queries at `<= 80` IDs to stay within D1's bind-parameter limit).
  - `comment:after-moderate`, `comment:after-delete`, `comment:after-batch` (`parallel`): post-mutation side-effect hooks.

</details>
