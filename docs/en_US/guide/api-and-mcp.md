# API Tokens & MCP Server

Create one **Personal Access Token (PAT)** (`rin_pat_*`) to use both Rin's HTTP REST API (`/api/v1/*`) and the built-in **Streamable HTTP MCP server** (`/api/mcp`).

---

## 1. Create a Token

1. Go to **Admin → API Tokens** (`/admin/tokens`) and click **Create Token**.
2. Copy `rin_pat_...` immediately—the raw secret is shown only once.

| Role | Token Capabilities |
| :--- | :--- |
| **`admin`** | Full access (entries, moments, comments, friends, media, plugins, settings, users) |
| **`author`** | Manage own entries/moments, upload media, AI translate & summarize |
| **`member`** | Read public content, query own profile, read-only MCP tools |

---

## 2. REST API Quickstart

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

> [!TIP]
> Pass `Accept-Language: zh-CN` or `X-Rin-Locale: zh-CN` (`en`, `zh-CN`, `zh-TW`, `ja`) to localize API error messages.

Rin also exposes plugin runtime/purge routes (`/api/v1/admin/plugins/runtime`, `/:id/config`, `/:id/data`), declarative CRUD routes (`/api/v1/admin/resources/*`), and live endpoints (`/_live/boot.js`, `/_live/batch`, `/_live/f`).

---

## 3. Connect MCP (`/api/mcp`)

The `mcp` plugin runs as an equal built-in plugin providing the `"mcp"` service, so other plugins can register tools via `ctx.inject(["mcp"], ...)`.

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

### Built-in MCP Tools

| Tools | Permission | Purpose |
| :--- | :--- | :--- |
| `get_site_info`, `search_entries` | Authenticated | Site metadata and full-text search |
| `list_entries`, `get_entry`, `create_entry`, `update_entry`, `delete_entry` | `entries:manage` | Manage posts & pages |
| `list_moments`, `create_moment`, `update_moment`, `delete_moment` | `moments:manage` | Manage moments (`list_moments` is public-read) |
| `list_comments`, `moderate_comment`, `delete_comment` | `comments:moderate` | Moderate & delete comments |
| `list_friends`, `create_friend`, `update_friend`, `delete_friend` | `friends:manage` | Manage friend links |
| `list_media` | `media:upload` | List media assets & reference counts |
| `get_analytics_overview` | `site:manage` | Site-wide PV/UV overview |

> [!NOTE]
> All list tools paginate (`limit=20, offset=0`), and `get_entry`, `list_moments`, and `list_media` omit heavy fields like `renderedHtml` by default—pass `includeRenderedHtml: true` when you need them.
