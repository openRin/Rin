# Comments

`comments` provides threaded guest and member discussions on posts and pages, featuring Cloudflare Turnstile verification, optional moderation before publishing, notification dispatching, per-entry admin moderation views, and static SSR rendering paired with a zero-Vue interactive island.

## Architecture Overview

1. **Static SSR + lightweight island**: During SSR, `comments` hooks into `ssr.extendPageBatch("entry")` and the `entry:after-content` slot to render approved threads directly as static HTML (`StaticComments` / `CommentThread`). The zero-Vue `Comments` island only opens the composer dialog, checks session status, and mounts Turnstile when a reader clicks "Write a comment" or "Reply".
2. **Spam protection & pre-submission hook**: `POST /api/v1/comments` enforces rate limiting (20 requests / 60s, skipped for admins), invokes the `comment:before-create` bail event so third-party anti-spam plugins can reject submissions, and verifies Turnstile via `requiresServices: ["turnstile"]`.
3. **Async notifications & analytics integration**: Comment submissions, admin replies, and pending-comment approvals enqueue `notifications:dispatch`—covering admin events (`comment.pending`, `comment.replied`, `comment.created`, never triggered by the admin's own posts) and direct reader email notices (`comment.replyNotice`, `comment.approvedNotice` with deterministic idempotency keys, `#comment-<id>` deep links, and self-reply/admin deduplication)—while emitting `comment:after-create` (consumed by `analytics-insights`) and contributing `pendingComments` to `analytics:overview-batch`.

```text
plugins/comments/
├── rin.plugin.json
└── src/
    ├── server.ts                  # Server entry, notifier events, settings & analytics overview batch hook
    ├── server/
    │   ├── routes-public.ts       # /v1/comments public read & submit (rate limit, Turnstile, hooks)
    │   ├── routes-admin.ts        # /v1/admin/comments list, per-entry summary, patch & delete
    │   ├── routes-admin-create.ts # Admin /batch actions & direct import creation
    │   ├── mappers.ts             # DTO mappers & website URL sanitization
    │   ├── comment-notifications.ts # Unified notification triggers, dedup & batch dispatch
    │   ├── notification-events.ts # 5 comment notification events (admin + direct reader notices)
    │   ├── notification-reader-events.ts # Reader email events (replyNotice / approvedNotice) & 4-locale templates
    │   ├── settings.ts            # comments.config (requireApproval / notifyOnReply / notifyOnApproval)
    │   └── mcp-tools.ts           # 5 MCP moderation tools
    ├── migrations.ts              # 0001_init_comments.sql
    ├── ssr.tsx                    # extendPageBatch("entry") & entry:after-content slot
    ├── ssr/
    │   ├── StaticComments.tsx     # Static comments container & Comments island mount
    │   └── CommentThread.tsx      # Recursive threaded comments renderer
    ├── island.ts                  # Comments island (click delegation, draft autosave, Turnstile, DOM append)
    ├── island/
    │   └── island-dom.ts          # Identity form & thread DOM builders
    ├── styles.less                # Comment list, nested sub-reply panel & reply button styles
    ├── admin.ts                   # /comments route, nav item & settings section
    └── admin/                     # CommentsPage, CommentItemCard, CommentEditDialog, etc.
```

## Manifest & Capabilities

| Manifest Field | Value |
| :--- | :--- |
| `id` | `comments` |
| `defaultEnabled` / `locked` | `true` / `false` |
| `ownedTables` | `["comments"]` |
| Entrypoints | `server: ./src/server.ts`, `ssr: ./src/ssr.tsx`, `admin: ./src/admin.ts`, `styles: ./src/styles.less`, `migrations: ./src/migrations.ts` |
| `islands` | `{ "Comments": "./src/island.ts" }` |
| `serverCapabilities.routes` | `["/v1/comments", "/v1/admin/comments"]` |
| `serverCapabilities.publicReadRoutes` | `["/v1/comments"]` |
| `serverCapabilities.events` | `["analytics:overview-batch", "admin:settings-sections"]` |
| `serverCapabilities.services` | `["mcp", "notifier"]` |
| `serverCapabilities.requiresServices` | `["turnstile"]` (ensures `turnstile` activates before handling comment submissions) |
| Server DI `inject` | Required: `["router"]`; Optional: `["notifier", "mcp", "turnstile"]` |
| SSR / Admin DI `inject` | `["ssr"]` / `["admin"]` |

**Notifier events & settings**:
- **Admin events (`audience: "admin"`)**: `comment.pending`, `comment.created`, and `comment.replied` — skipped when the commenter is an administrator.
- **Reader email events (`audience: "recipient"`)**: `comment.replyNotice` (emailed to the parent commenter on an approved reply) and `comment.approvedNotice` (emailed to the commenter when a pending comment is approved), delivered directly through an enabled email channel with 4-locale templates (`en`, `zh-CN`, `zh-TW`, `ja`), `#comment-<id>` anchor links, deterministic idempotency keys, and self-reply / admin deduplication.
- **Template variables**: All 5 comment notification events expose `avatarUrl` (using the user's explicit avatar when present, otherwise resolved via the configured Gravatar / custom CDN mirror URL, or `""` when disabled or without an email).
- **Settings section**: `id: "comments"` backed by `comments.config` (`{ requireApproval: boolean, notifyOnReply: boolean, notifyOnApproval: boolean }`, defaulting to `{ requireApproval: false, notifyOnReply: true, notifyOnApproval: true }`).

| Scenario | Admin Notification | Reader Email Notice |
| :--- | :--- | :--- |
| Admin posts top-level comment | None | None |
| Admin replies to a visitor (public or admin API) | None | `comment.replyNotice` (when `notifyOnReply` is on & parent has an email) |
| Visitor posts auto-approved top-level comment | `comment.created` | None |
| Visitor replies to another visitor (auto-approved) | `comment.replied` | `comment.replyNotice` (skipped for self-replies or replies to an admin) |
| Visitor submits a pending comment or reply | `comment.pending` | None until approved |
| Admin approves pending comment(s) (single or batch) | None | `comment.approvedNotice` (if `notifyOnApproval` is on) + `comment.replyNotice` for replies; re-editing already-approved comments sends nothing |

## HTTP API & MCP Tools

### HTTP API

| Method | Path | Auth / Permission | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/comments?entryId=<id>` | Public | List `approved` comments for a publicly viewable entry |
| `POST` | `/api/v1/comments` | Public / Member | Submit comment or reply; rate limited (20/60s, skipped for admin); runs `comment:before-create`, Turnstile, `media:sync-references`, notifications, and `comment:after-create` |
| `GET` | `/api/v1/admin/comments/entries` | `comments:moderate` | Aggregated comment counts (`total`, `pending`, `approved`, `rejected`) and latest timestamp per entry |
| `GET` | `/api/v1/admin/comments` | `comments:moderate` | List comments filtered by `status`, `entryId`, and pagination (default 20, max 100; 200 cap when unpaginated) |
| `POST` | `/api/v1/admin/comments` | `comments:moderate` | Admin create/import comment (bypasses Turnstile, supports custom `status` and `createdAt`) |
| `POST` | `/api/v1/admin/comments/batch` | `comments:moderate` | Bulk `approve`, `reject`, or `delete` (detaches child `parent_id` and cleans `media_references` on delete) |
| `PATCH` | `/api/v1/admin/comments/:id` | `comments:moderate` | Update `status`, `content`, guest fields, or `createdAt`; re-syncs media references if content changes |
| `DELETE` | `/api/v1/admin/comments/:id` | `comments:moderate` | Delete a single comment (detaches child replies and clears media references if present) |

### MCP Tools

| Tool Name | Mutating | Required Permission | Description |
| :--- | :---: | :--- | :--- |
| `list_comments` | No | `comments:moderate` | Paginated comment listing with optional `status` and `entryId` filters |
| `create_comment` | Yes | `comments:moderate` | Create/import a comment with optional `parentId`, `status`, and `createdAt` (bypasses Turnstile) |
| `update_comment` | Yes | `comments:moderate` | Update comment content, status, author fields, or timestamp by ID |
| `moderate_comment` | Yes | `comments:moderate` | Set comment status to `pending`, `approved`, or `rejected` |
| `delete_comment` | Yes | `comments:moderate` | Delete a comment by ID |

## Database Tables & Migrations

Migration file: `src/migrations.ts` (`0001_init_comments.sql`). Purging `comments` automatically drops the `comments` table.

### `comments`

| Column | Type & Constraints | Description |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Comment ID |
| `entry_id` | `INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE` | Target entry ID |
| `user_id` | `INTEGER REFERENCES users(id) ON DELETE SET NULL` | Registered user ID (`NULL` for guests) |
| `parent_id` | `INTEGER` | Parent comment ID for replies (`NULL` for top-level) |
| `guest_name` / `guest_email` / `guest_website` | `TEXT DEFAULT '' NOT NULL` | Display name, email, and sanitized website URL |
| `content` | `TEXT NOT NULL` | Comment body |
| `status` | `TEXT DEFAULT 'approved' NOT NULL` | `pending`, `approved`, or `rejected` |
| `created_at` / `updated_at` | `TEXT NOT NULL` | ISO-8601 UTC timestamps |

Indexes: `comments_entry_status_idx (entry_id, status, created_at)` and `comments_created_at_idx (created_at DESC)`.

## SSR Slots, Island & Admin Extensions

- **SSR (`src/ssr.tsx`)**:
  - `ssr.extendPageBatch("entry", ...)`: queries approved comments inside the entry detail D1 batch and populates `state.comments`.
  - `ssr.addSlot("entry:after-content", ...)`: renders `StaticComments` when `mode === "entry"`, outputting the static thread and mounting the `Comments` island.
- **Client Island (`Comments` → `src/island.ts`)**:
  - Props: `{ entryId: number, locale: SupportedLocale, turnstileSiteKey?: string }`.
  - Behavior: delegates clicks on `[data-rin-new-comment]` and `[data-rin-comment-reply-id]`, persists drafts in `localStorage` under `rin-comment-draft-<entryId>`, lazily probes `/api/v1/auth/me` (with an 800ms timeout race) when opening the dialog, and appends approved comments directly to the DOM via `appendCommentToThread`.
- **Admin (`src/admin.ts`)**:
  - Registers `/comments` route and `comments` nav item (`section: "content", order: 30`).
  - Injects `comments-settings` (`order: 30`) into `settings:sections`.

## Extension Points & Code Examples

| Event | Dispatch | Payload | Purpose |
| :--- | :--- | :--- | :--- |
| `comment:before-create` | `bail` | `{ entryId, content, guestName, guestEmail }` | Return `{ reject: true, reason: "..." }` to reject a public comment with HTTP 403 |
| `comment:after-create` | `parallel` | `{ db, env, commentId, entryId, status, authorName, pagePath, ip, region }` | Post-creation side effects (consumed by `analytics-insights`) |

### Example: Custom anti-spam filter plugin

```ts
import "@openrin/blog-core/events";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";

const BLOCKED_KEYWORDS = ["free-casino", "buy-backlinks"];

export default defineServerPlugin({
  id: "comment-antispam",
  name: "Comment Anti-Spam",
  apply(ctx) {
    ctx.on("comment:before-create", ({ content, guestName }) => {
      const text = `${guestName} ${content}`.toLowerCase();
      if (BLOCKED_KEYWORDS.some((kw) => text.includes(kw))) {
        return { reject: true, reason: "Comment blocked by anti-spam filter" };
      }
      return undefined;
    });

    ctx.on("comment:after-create", async ({ commentId, entryId, status }) => {
      console.log(`New comment #${commentId} on entry #${entryId} (${status})`);
    });
  },
});
```
