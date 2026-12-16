# API 令牌与插件化 MCP 服务

Rin 提供 **个人访问令牌（PAT）**（`rin_pat_*`），可同时用于 HTTP REST API（`/api/v1/*`）以及作为内置平等插件运行的 **Streamable HTTP MCP 服务端点**（`/api/mcp`）。在 v3 架构中，`mcp` 插件通过 `@openrin/plugin-kernel` 对外提供 `"mcp"` 服务，任意插件均可通过 `ctx.inject(["mcp"], ...)` 可选注册自己的工具。

> 除核心内容接口外，v3 还提供插件运行时观测与清理接口（`/api/v1/admin/plugins/runtime`、`/:id/config`、`/:id/data`）、声明式资源接口（`/api/v1/admin/resources/*`）与双模实时端点（`/_live/boot.js`、`/_live/batch`、`/_live/f`）。

---

## 1. 创建 API 令牌

1. 登录管理后台并进入 **API 令牌**（`/admin/tokens`）。
2. 点击 **生成访问令牌**，输入唯一名称（按用户维度不区分大小写）。
3. 立即复制保存生成的令牌（`rin_pat_...`）。出于安全考虑，明文密钥仅展示一次，D1 数据库中仅保存 SHA-256 哈希与前缀。

### 权限范围（RBAC）

API 令牌会完整继承创建者的用户角色权限：

| 角色 | 可用权限 |
| :--- | :--- |
| `admin` | 文章、页面、动态、评论、友链、媒体、统计、站点设置、用户与令牌的完整管理权限 |
| `author` | 管理自己的文章与动态、上传媒体、使用 AI 翻译与摘要 |
| `member` | 读取公开内容、查询个人资料（`/api/v1/auth/me`）、调用只读 MCP 工具（`get_site_info`、`search_entries`、`list_moments`） |

---

## 2. 调用 REST API

在请求头 `Authorization` 中携带令牌：

```bash
curl -H "Authorization: Bearer rin_pat_YOUR_TOKEN" \
  https://your-site.example/api/v1/auth/me
```

可选多语言响应头：

- `Accept-Language: zh-CN` 或 `X-Rin-Locale: zh-CN`（支持 `en`、`zh-CN`、`zh-TW`、`ja`），用于本地化接口错误提示。

### 常用接口示例

```bash
# 获取当前令牌可见的文章列表
curl -H "Authorization: Bearer rin_pat_YOUR_TOKEN" \
  https://your-site.example/api/v1/admin/entries

# 创建一篇草稿文章（省略 "slug" 时自动分配数字 ID，同时支持 Unicode Slug）
curl -X POST https://your-site.example/api/v1/admin/entries \
  -H "Authorization: Bearer rin_pat_YOUR_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "slug": "hello-from-api",
    "type": "post",
    "status": "draft",
    "translations": [
      { "locale": "zh-CN", "title": "来自 API 的问候", "contentMd": "通过 PAT 创建。" }
    ]
  }'

# 触发全量 R2 静态镜像同步（需 `site:manage` 权限且已绑定 `SITE_BUCKET`）
curl -X POST https://your-site.example/api/v1/admin/mirror/sync \
  -H "Authorization: Bearer rin_pat_YOUR_TOKEN"
```

---

## 3. 内置 MCP 服务（`/api/mcp`）

Rin 原生提供无状态 **Streamable HTTP** [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) 端点：

```text
https://your-site.example/api/mcp
```

该端点直接运行在 Cloudflare Worker 内部，无需额外进程或绑定。

### Claude Code

```bash
claude mcp add --transport http rin https://your-site.example/api/mcp \
  --header "Authorization: Bearer rin_pat_YOUR_TOKEN"
```

### Cursor / Antigravity / Windsurf（`mcpServers` JSON）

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

### 使用 `curl` 快速验证

```bash
# 1. 初始化握手
curl -X POST https://your-site.example/api/mcp \
  -H "Authorization: Bearer rin_pat_YOUR_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"curl","version":"1.0"}}}'

# 2. 查询当前令牌权限下的可用工具列表
curl -X POST https://your-site.example/api/mcp \
  -H "Authorization: Bearer rin_pat_YOUR_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
```

### 内置 MCP 工具清单

`tools/list` 会根据令牌所属用户的 RBAC 角色自动过滤工具：

| 工具名 | 所需权限 | 说明 |
| :--- | :--- | :--- |
| `get_site_info` | 已认证 | 获取站点配置、已启用模块/语言及当前用户信息 |
| `search_entries` | 已认证 | 全文检索已发布文章与页面（支持 `limit` / `offset` 分页） |
| `list_entries` | `entries:manage:own` / `any` | 列出文章或页面（支持 `type` / `status` 过滤及 `limit` / `offset` 分页） |
| `get_entry` | `entries:manage:own` / `any` | 按 ID 获取条目详情；默认剔除 `renderedHtml` 和 `toc`，支持 `locale`、`includeRenderedHtml`、`includeToc` 按需取回 |
| `create_entry` | `entries:manage:own` / `any` | 创建文章/页面（支持完整 `translations` 或简写 `title` + `contentMd`） |
| `update_entry` | `entries:manage:own` / `any` | 按 ID 局部更新条目 |
| `delete_entry` | `entries:manage:own` / `any` | 按 ID 删除条目 |
| `list_moments` | 已认证 | 列出动态列表（支持 `limit` / `offset` 分页；默认剔除 `renderedHtml` 和 `translations`，支持 `includeRenderedHtml`、`includeTranslations`） |
| `create_moment` | `moments:manage:own` / `any` | 发布新动态 |
| `update_moment` | `moments:manage:own` / `any` | 按 ID 更新动态 |
| `delete_moment` | `moments:manage:own` / `any` | 按 ID 删除动态 |
| `list_comments` | `comments:moderate` | 按 `status` / `entryId` 筛选评论（支持 `limit` / `offset` 分页） |
| `moderate_comment` | `comments:moderate` | 审核通过或拒绝评论 |
| `delete_comment` | `comments:moderate` | 按 ID 删除评论 |
| `list_friends` | `friends:manage` | 列出友链（支持 `status` 过滤及 `limit` / `offset` 分页） |
| `create_friend` | `friends:manage` | 创建友链 |
| `update_friend` | `friends:manage` | 按 ID 更新友链 |
| `delete_friend` | `friends:manage` | 按 ID 删除友链 |
| `list_media` | `media:upload` | 列出媒体资源及其引用计数（支持 `limit` / `offset` 分页；默认剔除 `references` 和 `variants`，支持 `includeReferences`、`includeVariants`） |
| `get_analytics_overview` | `site:manage` | 获取全站 PV/UV 统计概览 |

#### 分页与按需字段约定

- **分页参数**：所有列表/搜索类工具（`search_entries`、`list_entries`、`list_moments`、`list_comments`、`list_friends`、`list_media`）均支持 `limit`（默认 `20`）和 `offset`（默认 `0`），并返回 `{ items, total, limit, offset, hasMore, nextOffset }`，避免单次响应过长被客户端截断。
- **按需字段**：为节省模型上下文，`get_entry`、`list_moments`、`list_media` 默认省略冗余的大字段（如 `renderedHtml`、`toc`、`translations`、`references`、`variants`），并保留计数或可用语言列表（`availableLocales`、`referenceCount`、`variantCount`）；需要时传入对应的 `include*` 布尔参数或 `locale` 即可捞取。
