# API & MCP

Create a Personal Access Token (`rin_pat_*`) in Admin to authenticate both Rin's HTTP REST API (`/api/v1/*`) and the built-in Streamable HTTP MCP server (`/api/mcp`).

## Creating a Token

1. Open **Admin → API Tokens** (`/admin/tokens`) and click **Create Token**.
2. Copy `rin_pat_...` right away—the raw secret is only shown once.

Token capabilities depend on your role:

| Role | Capabilities |
| :--- | :--- |
| `admin` | Full access (entries, moments, comments, friends, media, plugins, settings, users) |
| `author` | Manage own entries and moments, upload media, run AI translation and summaries |
| `member` | Read public content, view own profile, call read-only MCP tools |

## Calling the REST API

```bash
# List entries (supports type, status, sort=updated|created|published)
curl -H "Authorization: Bearer rin_pat_YOUR_TOKEN" \
  https://blog.example.com/api/v1/admin/entries

# Create a draft post
curl -X POST https://blog.example.com/api/v1/admin/entries \
  -H "Authorization: Bearer rin_pat_YOUR_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "slug": "hello-from-api",
    "type": "post",
    "status": "draft",
    "translations": [{ "locale": "en", "title": "Hello from API", "contentMd": "Written via PAT." }]
  }'
```

Pass `Accept-Language: zh-CN` or `X-Rin-Locale: zh-CN` (`en`, `zh-CN`, `zh-TW`, `ja`) for localized API error messages.

Rin also exposes plugin runtime routes (`/api/v1/admin/plugins/runtime`, `/:id/config`, `/:id/data`) and declarative resource routes (`/api/v1/admin/resources/*`).

## Connecting MCP

### Claude Code

```bash
claude mcp add --transport http rin https://blog.example.com/api/mcp \
  --header "Authorization: Bearer rin_pat_YOUR_TOKEN"
```

### Cursor / Antigravity / Windsurf

```json
{
  "mcpServers": {
    "rin": {
      "url": "https://blog.example.com/api/mcp",
      "headers": { "Authorization": "Bearer rin_pat_YOUR_TOKEN" }
    }
  }
}
```

### Built-in Tools

Rin exposes **26 built-in MCP tools** (1 platform core tool + 25 blog plugin tools):

| Tools | Permission | Purpose |
| :--- | :--- | :--- |
| `get_site_info`, `search_entries` | Authenticated | Site metadata and full-text search |
| `list_entries`, `get_entry`, `create_entry`, `update_entry`, `delete_entry` | `entries:manage` | Manage posts and pages |
| `list_media`, `upload_media`, `delete_media` | `media:upload` | List media and reference counts, upload via URL or base64, delete or batch-delete assets |
| `list_unexpected_media`, `delete_unexpected_media` | `site:manage` | List and remove unindexed storage objects outside the media DB index |
| `list_comments`, `create_comment`, `update_comment`, `moderate_comment`, `delete_comment` | `comments:moderate` | List, create/import (bypasses Turnstile), edit, approve/reject, and delete comments |
| `list_moments`, `create_moment`, `update_moment`, `delete_moment` | `moments:manage` | Manage moments (`list_moments` is public-read) |
| `list_friends`, `create_friend`, `update_friend`, `delete_friend` | `friends:manage` | Manage friend links |
| `get_analytics_overview` | `site:manage` | Site-wide PV/UV overview |

To keep responses compact for AI clients, list tools paginate by default (`limit=20, offset=0`), and `get_entry`, `list_moments`, and `list_media` omit heavy fields such as `renderedHtml`, `references`, and `variants` unless you pass `includeRenderedHtml: true`, `includeReferences: true`, or `includeVariants: true`.

When authoring technical articles with `create_entry` or `update_entry`, AI clients can embed interactive ```` ```html live title="..." height="320" ```` visualizers styled with host `--rin-*` theme variables and `window.rin` (see [User Handbook](./user-handbook.md)). Only `admin` tokens may pass `allowRawHtml: true` on an entry to bypass body HTML sanitization (defaults to `false`).

> [!TIP]
> Building a plugin? Register custom MCP tools via `ctx.inject(["mcp"], ...)`—see [Feature Modules & Server](../plugins/module-development.md).
