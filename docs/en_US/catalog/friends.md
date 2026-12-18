# Friends

`friends` provides Rin's blogroll directory, a public friend-link application flow with interactive client-side avatar cropping and upload, external avatar localization to R2/S3, scheduled Cloudflare Cron health checks, and Declarative Resource registration via `@openrin/edge-core/resources`.

## Architecture Overview

1. **Public application & atomic write**: The `/friends` SSR page lazily hydrates the zero-Vue `FriendApply` island (`hydrate: "idle"`), allowing visitors to paste an avatar URL or upload and crop an avatar (`multipart/form-data`, max 2 MB). On upload, the server invokes `media:store-image` (`deferDbInsert: true`, `verifyMagicBytes: true`), combines the media asset insert and friend row insert into one atomic D1 `db.batch()`, and enqueues a `friend.applied` notification.
2. **Avatar localization & Cron health checks**:
   - `POST /api/v1/admin/friends/localize-avatars` downloads external avatars with 4-way concurrency (SSRF host blocklist, 8s timeout, magic-byte/SVG sniffing), stores them through `media`, updates `avatar_url`, and syncs `media_references`.
   - Registers the `friends:health` Cron task (and manual endpoint) to probe up to 20 approved links per run ordered by `last_checked_at ASC` at 6-way concurrency (`HEAD` with 4s timeout, falling back to `GET` on 405/403/400/501), recording `healthy` or `unreachable`.
3. **Declarative Resource & cross-plugin integration**: Optionally registers `friends/links` with `@openrin/edge-core/resources`, depends on `turnstile` via `requiresServices`, consumes `ssrMedia`, and contributes to `sitemap:urls` and `analytics:overview-batch` (`pendingFriends`).

```text
plugins/friends/
├── rin.plugin.json
└── src/
    ├── server.ts                  # Server entry, Cron, notifier event, settings & Declarative Resource
    ├── server/
    │   ├── routes.ts              # Router re-exports
    │   ├── routes-public.ts       # /v1/friends list & /apply (JSON/multipart, rate limit, Turnstile)
    │   ├── routes-admin.ts        # /v1/admin/friends CRUD, /batch, /check-health, /localize-avatars
    │   ├── friends-avatars.ts     # SSRF-safe external avatar fetcher & localizer
    │   ├── friends-health.ts      # Concurrent URL health checker
    │   ├── fast-reader.ts         # fetchFriendsPageFast (approved links, noticeHtml & media variants)
    │   ├── notification-events.ts # 4-locale friend.applied notification event & default templates
    │   ├── settings.ts            # friends.config (autoAccept) & friends.notice (Markdown notice)
    │   └── mcp-tools.ts           # 4 MCP tools
    ├── migrations.ts              # 0001_init_friends.sql
    ├── ssr.tsx                    # /friends SSR page, nav item & idle-hydrated FriendApply island
    ├── island.ts                  # FriendApply island (dialog, Turnstile, JSON/multipart submission)
    ├── island/
    │   ├── friend-avatar-upload.ts  # Avatar URL / file mode toggle & preview
    │   └── friend-avatar-cropper.ts # Zero-dependency Canvas avatar cropper
    ├── admin.ts                   # /friends route, nav item & settings section
    └── admin/                     # FriendsPage, FriendEditorDialog, FriendsNoticeDialog, etc.
```

## Manifest & Capabilities

| Manifest Field | Value |
| :--- | :--- |
| `id` | `friends` |
| `defaultEnabled` / `locked` | `true` / `false` |
| `ownedTables` | `["friends"]` |
| Entrypoints | `server: ./src/server.ts`, `ssr: ./src/ssr.tsx`, `admin: ./src/admin.ts`, `migrations: ./src/migrations.ts` |
| `islands` | `{ "FriendApply": "./src/island.ts" }` |
| `serverCapabilities.routes` | `["/v1/friends", "/v1/admin/friends"]` |
| `serverCapabilities.publicReadRoutes` | `["/v1/friends"]` |
| `serverCapabilities.events` | `["sitemap:urls", "analytics:overview-batch", "admin:settings-sections"]` |
| `serverCapabilities.services` | `["mcp", "resources", "cron", "notifier"]` |
| `serverCapabilities.requiresServices` | `["turnstile"]` |
| Server DI `inject` | Required: `["router", "cron"]`; Optional: `["notifier", "mcp", "turnstile"]` (plus `ctx.inject(["resources"])` in `apply`) |
| SSR DI `inject` | Required: `["ssr"]`; Optional: `["ssrMedia"]` |
| Admin DI `inject` | `["admin"]` |

**Cron, Notifier & Settings**:
- **Cron task**: `friends:health` probes approved links on schedule.
- **Notifier event**: `friend.applied` with 4-locale (`en`, `zh-CN`, `zh-TW`, `ja`) default templates (variables: `siteName`, `title`, `author`, `description`, `content`, `siteUrl`, `url`, `status`, `statusLabel`, `adminUrl`, `timestamp`).
- **Settings section**: `id: "friends"` manages both `friends.config` (`{ autoAccept: boolean }`, private) and `friends.notice` (`{ noticeMd, noticeHtml }`, public, compiles up to 10,000 chars of Markdown into sanitized HTML on save).

## HTTP API & MCP Tools

### HTTP API

| Method | Path | Auth / Permission | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/friends` | Public | List approved friend links |
| `POST` | `/api/v1/friends/apply` | Public (15 req / 60s, admin skipped) | Submit friend application via JSON or `multipart/form-data` (`avatarFile` ≤ 2 MB); verifies Turnstile for non-admins; honors `autoAccept` |
| `GET` | `/api/v1/admin/friends` | `friends:manage` | List all friend links with optional `status` filter and pagination |
| `POST` | `/api/v1/admin/friends` | `friends:manage` | Create a friend link directly and sync `media:sync-references` (`refKind: "friend"`) |
| `POST` | `/api/v1/admin/friends/check-health` | `friends:manage` | Manually run a batch health check across approved links |
| `POST` | `/api/v1/admin/friends/batch` | `friends:manage` | Bulk `approve`, `reject`, or `delete` |
| `POST` | `/api/v1/admin/friends/localize-avatars` | `friends:manage` | Fetch external avatars and store them in the Media Library (skips already-local URLs) |
| `PATCH` | `/api/v1/admin/friends/:id` | `friends:manage` | Update friend details, sort order, or status and re-sync media references |
| `DELETE` | `/api/v1/admin/friends/:id` | `friends:manage` | Delete a friend link and clear its `media_references` |

### MCP Tools

| Tool Name | Mutating | Required Permission | Description |
| :--- | :---: | :--- | :--- |
| `list_friends` | No | `friends:manage` | Paginated friend list with optional `status` filter |
| `create_friend` | Yes | `friends:manage` | Create a friend link (`name`, `siteUrl`, `avatarUrl` required) |
| `update_friend` | Yes | `friends:manage` | Update friend fields or moderation status by ID |
| `delete_friend` | Yes | `friends:manage` | Delete a friend link by ID |

## Database Tables & Migrations

Migration file: `src/migrations.ts` (`0001_init_friends.sql`). Purging `friends` automatically drops the `friends` table.

### `friends`

| Column | Type & Constraints | Description |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Friend link ID |
| `name` / `description` | `TEXT NOT NULL` / `TEXT DEFAULT ''` | Site name and short bio |
| `avatar_url` / `site_url` / `rss_url` | `TEXT` | Avatar URL (`/blob/` or `http(s)://`), site URL, and optional RSS feed URL |
| `user_id` | `INTEGER REFERENCES users(id) ON DELETE SET NULL` | Applicant user ID (`NULL` for guests) |
| `status` | `TEXT DEFAULT 'pending' NOT NULL` | `pending`, `approved`, or `rejected` |
| `health_status` | `TEXT DEFAULT 'unknown' NOT NULL` | `unknown`, `healthy`, or `unreachable` |
| `last_checked_at` | `TEXT` | Timestamp of last health probe |
| `sort_order` | `INTEGER DEFAULT 0 NOT NULL` | Ascending display order weight |
| `created_at` / `updated_at` | `TEXT NOT NULL` | ISO-8601 UTC timestamps |

Index: `friends_status_order_idx (status, sort_order, created_at)`.

## SSR Page, Island & Admin Extensions

- **SSR Nav item**: `/friends` (`order: 30`, label key `nav.friends`).
- **SSR Page (`friends`)**:
  - Matches `/friends`, loads approved friends and compiled `noticeHtml` via `fetchFriendsPageFast` (with optional `ssrMedia.fetchVariants`).
  - Renders the `FriendApply` island with `hydrate: "idle"` and passes `model: { site, friends, noticeHtml }` plus `slots.friendApply` to `theme.pages.Friends` (with a `theme.Layout` fallback).
- **Client Island (`FriendApply` → `src/island.ts`)**:
  - Props: `{ locale: SupportedLocale, turnstileSiteKey?: string }`.
  - Renders the application trigger and modal form, featuring a zero-dependency Canvas avatar cropper (`friend-avatar-cropper.ts`), URL/file upload switcher (`friend-avatar-upload.ts`), and Turnstile integration, submitting either `multipart/form-data` or JSON to `/api/v1/friends/apply`.
- **Admin (`src/admin.ts`)**:
  - Registers `/friends` route and `friends` nav item (`section: "content", order: 40`).
  - Injects `friends-settings` (`order: 40`) into `settings:sections`.
- **Declarative Resource (`@openrin/edge-core/resources`)**:
  - Registers `resources.register("friends", { id: "links", permission: "site:manage", ... })` with searchable `name`/`site_url` columns, `status` filter, CRUD form fields, and `approve`/`reject` actions.

## Extension Points & Code Examples

### Example 1: Register a Declarative Resource following `friends`'s pattern

```ts
import type { ResourceRuntimeService } from "@openrin/edge-core/resources";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";

export default defineServerPlugin({
  id: "sponsors",
  name: "Sponsors",
  apply(ctx) {
    ctx.inject(["resources"], (resCtx) => {
      const resources = resCtx.require("resources") as ResourceRuntimeService;
      resCtx.onDispose(
        resources.register("sponsors", {
          id: "list",
          label: "Sponsors",
          permission: "site:manage",
          source: { kind: "d1-table", table: "sponsors", defaultSort: { field: "sort_order", dir: "asc" } },
          columns: [
            { key: "name", label: "Name", searchable: true, sortable: true },
            { key: "site_url", label: "URL", type: "url" },
          ],
          form: {
            fields: [
              { key: "name", label: "Name", type: "string", required: true },
              { key: "site_url", label: "Site URL", type: "url", required: true },
            ],
          },
          invalidateTags: ["sponsors:list"],
        }),
      );
    });
  },
});
```

### Example 2: Render `noticeHtml` and the `friendApply` slot in a custom theme

```tsx
/** @jsxImportSource @openrin/jsx */
import { type RinTheme, raw } from "@openrin/theme-sdk";

export const theme: RinTheme = {
  // ...Layout and other pages
  pages: {
    Friends({ model, slots, render }) {
      const Layout = theme.Layout;
      return (
        <Layout site={model.site} render={render} headerActions={slots.headerActions} title="Friends">
          {model.noticeHtml ? <div class="friends-notice">{raw(model.noticeHtml)}</div> : null}
          <div class="friends-grid">
            {model.friends.map((f) => (
              <a key={f.id} href={f.siteUrl} target="_blank" rel="noopener noreferrer">
                <img src={f.avatarUrl} alt={f.name} />
                <strong>{f.name}</strong>
              </a>
            ))}
          </div>
          {slots.friendApply}
        </Layout>
      );
    },
  },
};
```
