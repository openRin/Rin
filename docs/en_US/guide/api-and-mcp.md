# API Tokens & MCP Server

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
# List entries
curl -H "Authorization: Bearer rin_pat_YOUR_TOKEN" \
  https://your-site.example/api/v1/admin/entries

# Create a draft post
curl -X POST https://your-site.example/api/v1/admin/entries \
  -H "Authorization: Bearer rin_pat_YOUR_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "slug": "hello-from-api",
    "type": "post",
    "status": "draft",
    "translations": [{ "locale": "en", "title": "Hello from API", "contentMd": "Written via PAT." }]
  }'
```

Pass `Accept-Language: zh-CN` or `X-Rin-Locale: zh-CN` (`en`, `zh-CN`, `zh-TW`, `ja`) if you want localized API error messages.

Rin also exposes plugin management routes (`/api/v1/admin/plugins/runtime`, `/:id/config`, `/:id/data`) and declarative resource routes (`/api/v1/admin/resources/*`).

## Connecting MCP

The `mcp` plugin runs as a regular built-in plugin providing the `mcp` service, so other plugins can register tools through `ctx.inject(["mcp"], ...)`.

### Claude Code

```bash
claude mcp add --transport http rin https://your-site.example/api/mcp \
  --header "Authorization: Bearer rin_pat_YOUR_TOKEN"
```

### Cursor / Antigravity / Windsurf

```json
{
  "mcpServers": {
    "rin": {
      "url": "https://your-site.example/api/mcp",
      "headers": { "Authorization": "Bearer rin_pat_YOUR_TOKEN" }
    }
  }
}
```

### Built-in Tools

| Tools | Permission | Purpose |
| :--- | :--- | :--- |
| `get_site_info`, `search_entries` | Authenticated | Site metadata and full-text search |
| `list_entries`, `get_entry`, `create_entry`, `update_entry`, `delete_entry` | `entries:manage` | Manage posts and pages |
| `list_moments`, `create_moment`, `update_moment`, `delete_moment` | `moments:manage` | Manage moments (`list_moments` is public-read) |
| `list_comments`, `moderate_comment`, `delete_comment` | `comments:moderate` | Moderate and delete comments |
| `list_friends`, `create_friend`, `update_friend`, `delete_friend` | `friends:manage` | Manage friend links |
| `list_media` | `media:upload` | List media assets and reference counts |
| `get_analytics_overview` | `site:manage` | Site-wide PV/UV overview |

To keep responses compact for AI clients, list tools paginate by default (`limit=20, offset=0`), and `get_entry`, `list_moments`, and `list_media` omit heavy fields such as `renderedHtml` unless you pass `includeRenderedHtml: true`.
