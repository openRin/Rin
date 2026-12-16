# API Tokens & Plugin-Based MCP Server

Rin provides **Personal Access Tokens (PATs)** (`rin_pat_*`) for both the HTTP REST API (`/api/v1/*`) and the **Streamable HTTP MCP server** (`/api/mcp`). In Rin, `mcp` runs as an equal built-in plugin providing the `"mcp"` service so any plugin can optionally register tools via `ctx.inject(["mcp"], ...)`.

> Rin also exposes plugin runtime & purge endpoints (`/api/v1/admin/plugins/runtime`, `/:id/config`, `/:id/data`), declarative CRUD endpoints (`/api/v1/admin/resources/*`), and dual-mode live endpoints (`/_live/boot.js`, `/_live/batch`, `/_live/f`).

---

## 1. Creating an API Token

1. Sign in to the Admin dashboard (`/admin/tokens`).
2. Click **Create Token**, enter a unique name (per user, case-insensitive), and generate the token.
3. Copy the token immediately (`rin_pat_...`). For security, the raw secret is shown only once; only its SHA-256 hash and prefix are stored in D1.

### Permissions (RBAC)

Every API token inherits the exact role permissions of the user who created it:

| Role | Capabilities |
| :--- | :--- |
| `admin` | Full access to entries, moments, comments, friends, media, analytics, settings, users, and tokens |
| `author` | Manage own entries and moments, upload media, use AI translation/summary |
| `member` | Read public content, query own profile (`/api/v1/auth/me`), read-only public MCP tools (`get_site_info`, `search_entries`, `list_moments`) |

---

## 2. Using the REST API

Send the token in the `Authorization` header:

```bash
curl -H "Authorization: Bearer rin_pat_YOUR_TOKEN" \
  https://your-site.example/api/v1/auth/me
```

Optional localization headers:

- `Accept-Language: zh-CN` or `X-Rin-Locale: zh-CN` (`en`, `zh-CN`, `zh-TW`, `ja`) — localizes API error responses.

### Common Endpoints

```bash
# List entries accessible to your token
curl -H "Authorization: Bearer rin_pat_YOUR_TOKEN" \
  https://your-site.example/api/v1/admin/entries

# Create a draft post (omit "slug" to auto-assign the numeric entry ID; Unicode slugs are also supported)
curl -X POST https://your-site.example/api/v1/admin/entries \
  -H "Authorization: Bearer rin_pat_YOUR_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "slug": "hello-from-api",
    "type": "post",
    "status": "draft",
    "translations": [
      { "locale": "en", "title": "Hello from API", "contentMd": "Written via PAT." }
    ]
  }'

# Trigger a full R2 static mirror sync (requires `site:manage` and bound `SITE_BUCKET`)
curl -X POST https://your-site.example/api/v1/admin/mirror/sync \
  -H "Authorization: Bearer rin_pat_YOUR_TOKEN"
```

---

## 3. Built-in MCP Server (`/api/mcp`)

Rin exposes a stateless **Streamable HTTP** [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) endpoint at:

```text
https://your-site.example/api/mcp
```

It runs natively inside the Cloudflare Worker with zero extra bindings or processes.

### Claude Code

```bash
claude mcp add --transport http rin https://your-site.example/api/mcp \
  --header "Authorization: Bearer rin_pat_YOUR_TOKEN"
```

### Cursor / Antigravity / Windsurf (`mcpServers` JSON)

```json
{
  "mcpServers": {
    "rin": {
      "url": "https://your-site.example/api/mcp",
      "headers": {
        "Authorization": "Bearer rin_pat_YOUR_TOKEN"
      }
    }
  }
}
```

### Quick Verification via `curl`

```bash
# 1. Initialize
curl -X POST https://your-site.example/api/mcp \
  -H "Authorization: Bearer rin_pat_YOUR_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"curl","version":"1.0"}}}'

# 2. List tools available to your token's role
curl -X POST https://your-site.example/api/mcp \
  -H "Authorization: Bearer rin_pat_YOUR_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
```

### Built-in MCP Tools

`tools/list` automatically filters tools based on the token owner's RBAC role:

| Tool | Required Permission | Description |
| :--- | :--- | :--- |
| `get_site_info` | Authenticated | Site settings, enabled modules/locales, and token owner info |
| `search_entries` | Authenticated | Full-text search across published entries (supports `limit` / `offset` pagination) |
| `list_entries` | `entries:manage:own` / `any` | List posts or pages (supports `type` / `status` filters and `limit` / `offset` pagination) |
| `get_entry` | `entries:manage:own` / `any` | Get entry details by ID; omits `renderedHtml` and `toc` by default, with opt-in `locale`, `includeRenderedHtml`, `includeToc` |
| `create_entry` | `entries:manage:own` / `any` | Create a post/page (supports full `translations` or shorthand `title` + `contentMd`) |
| `update_entry` | `entries:manage:own` / `any` | Partially update an existing entry by ID |
| `delete_entry` | `entries:manage:own` / `any` | Delete an entry by ID |
| `list_moments` | Authenticated | List short-form moments (supports `limit` / `offset` pagination; omits `renderedHtml` and `translations` by default, opt-in via `includeRenderedHtml`, `includeTranslations`) |
| `create_moment` | `moments:manage:own` / `any` | Publish a new moment |
| `update_moment` | `moments:manage:own` / `any` | Update an existing moment by ID |
| `delete_moment` | `moments:manage:own` / `any` | Delete a moment by ID |
| `list_comments` | `comments:moderate` | List comments filtered by `status` / `entryId` (supports `limit` / `offset` pagination) |
| `moderate_comment` | `comments:moderate` | Approve or reject a comment |
| `delete_comment` | `comments:moderate` | Delete a comment by ID |
| `list_friends` | `friends:manage` | List friend links (supports `status` filter and `limit` / `offset` pagination) |
| `create_friend` | `friends:manage` | Create a friend link |
| `update_friend` | `friends:manage` | Update a friend link by ID |
| `delete_friend` | `friends:manage` | Delete a friend link by ID |
| `list_media` | `media:upload` | List uploaded media assets and reference counts (supports `limit` / `offset` pagination; omits `references` and `variants` by default, opt-in via `includeReferences`, `includeVariants`) |
| `get_analytics_overview` | `site:manage` | Get site-wide PV/UV analytics overview |

#### Pagination & Opt-in Fields

- **Pagination**: All list/search tools (`search_entries`, `list_entries`, `list_moments`, `list_comments`, `list_friends`, `list_media`) accept `limit` (default `20`) and `offset` (default `0`), returning `{ items, total, limit, offset, hasMore, nextOffset }` to prevent response truncation.
- **Opt-in heavy fields**: To keep model context compact, `get_entry`, `list_moments`, and `list_media` omit verbose fields (`renderedHtml`, `toc`, `translations`, `references`, `variants`) by default while preserving summary metadata (`availableLocales`, `referenceCount`, `variantCount`). Pass the corresponding `include*` boolean flags or `locale` when full details are needed.
