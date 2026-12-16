# API 令牌与 MCP 服务

创建一个 **个人访问令牌（PAT）**（`rin_pat_*`），就能同时访问 Rin 的 REST API（`/api/v1/*`）和内置 **Streamable HTTP MCP 服务端点**（`/api/mcp`）。

---

## 1. 创建令牌

1. 进入 **后台 → API 令牌**（`/admin/tokens`），点击 **生成访问令牌**。
2. 立即复制保存 `rin_pat_...`——出于安全考虑，明文只显示一次。

| 角色 | 令牌权限 |
| :--- | :--- |
| **`admin`** | 完整管理权限（文章、动态、评论、友链、媒体、插件、设置、用户） |
| **`author`** | 管理自己的文章与动态、上传媒体、AI 翻译与摘要 |
| **`member`** | 只读公开内容、查个人资料、调用只读 MCP 工具 |

---

## 2. 调用 REST API

```bash
# 获取文章列表
curl -H "Authorization: Bearer rin_pat_YOUR_TOKEN" \
  https://your-site.example/api/v1/admin/entries

# 创建草稿文章
curl -X POST https://your-site.example/api/v1/admin/entries \
  -H "Authorization: Bearer rin_pat_YOUR_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "slug": "hello-from-api",
    "type": "post",
    "status": "draft",
    "translations": [{ "locale": "zh-CN", "title": "来自 API 的问候", "contentMd": "通过 PAT 创建。" }]
  }'
```

> [!TIP]
> 附带 `Accept-Language: zh-CN` 或 `X-Rin-Locale: zh-CN`（支持 `en`、`zh-CN`、`zh-TW`、`ja`）可让接口返回本地化错误提示。

除业务接口外，Rin 还提供插件运行时接口（`/api/v1/admin/plugins/runtime`、`/:id/config`、`/:id/data`）、声明式资源接口（`/api/v1/admin/resources/*`）和双模实时端点（`/_live/boot.js`、`/_live/batch`、`/_live/f`）。

---

## 3. 连接 MCP 服务（`/api/mcp`）

`mcp` 本身作为一个平等的内置插件运行，对外提供 `"mcp"` 服务，任意插件都可以通过 `ctx.inject(["mcp"], ...)` 注册额外工具。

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

### 内置工具一览

| 工具 | 权限 | 说明 |
| :--- | :--- | :--- |
| `get_site_info` / `search_entries` | 已认证 | 站点信息、全文检索 |
| `list_entries` / `get_entry` / `create_entry` / `update_entry` / `delete_entry` | `entries:manage` | 文章与页面增删改查 |
| `list_moments` / `create_moment` / `update_moment` / `delete_moment` | `moments:manage` | 动态管理（`list_moments` 仅需已认证） |
| `list_comments` / `moderate_comment` / `delete_comment` | `comments:moderate` | 评论审核与删除 |
| `list_friends` / `create_friend` / `update_friend` / `delete_friend` | `friends:manage` | 友链管理 |
| `list_media` | `media:upload` | 媒体资源与引用计数 |
| `get_analytics_overview` | `site:manage` | 全站 PV/UV 概览 |

> [!NOTE]
> 为节省上下文，所有列表工具默认分页（`limit=20, offset=0`），`get_entry`、`list_moments`、`list_media` 默认省略 `renderedHtml` 等大字段，需要时传 `includeRenderedHtml: true` 等参数即可。
