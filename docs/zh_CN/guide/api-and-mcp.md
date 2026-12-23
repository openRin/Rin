# API 与 MCP

在管理后台创建一个个人访问令牌（`rin_pat_*`），就可以同时用于调用 Rin 的 REST API（`/api/v1/*`）和连接内置的 MCP 服务（`/api/mcp`）。

## 创建令牌

1. 打开 **管理后台 → API 令牌**（`/admin/tokens`），点击 **生成访问令牌**。
2. 立即复制并保存生成的 `rin_pat_...` 字符串，出于安全考虑，明文只显示这一次。

令牌权限取决于对应角色：

| 角色 | 权限范围 |
| :--- | :--- |
| `admin` | 完整管理权限（文章、动态、评论、友链、媒体、插件、设置、用户） |
| `author` | 管理自己的文章与动态、上传媒体、使用 AI 翻译与摘要 |
| `member` | 读取公开内容、查看个人资料、调用只读 MCP 工具 |

## 调用 REST API

```bash
# 获取文章列表（支持 type、status、sort=updated|created|published）
curl -H "Authorization: Bearer rin_pat_YOUR_TOKEN" \
  https://blog.example.com/api/v1/admin/entries

# 创建草稿文章
curl -X POST https://blog.example.com/api/v1/admin/entries \
  -H "Authorization: Bearer rin_pat_YOUR_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "slug": "hello-from-api",
    "type": "post",
    "status": "draft",
    "translations": [{ "locale": "zh-CN", "title": "来自 API 的问候", "contentMd": "通过 PAT 创建。" }]
  }'
```

如果希望接口返回本地化的错误提示，可以在请求头里带上 `Accept-Language: zh-CN` 或 `X-Rin-Locale: zh-CN`（支持 `en`、`zh-CN`、`zh-TW`、`ja`）。

除了常见的内容管理接口，Rin 还提供插件运行时接口（`/api/v1/admin/plugins/runtime`、`/:id/config`、`/:id/data`）和声明式资源接口（`/api/v1/admin/resources/*`）。

## 连接 MCP 服务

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

### 内置工具

当前共提供 **26 个内置 MCP 工具**（1 个平台核心工具 + 25 个博客插件工具）：

| 工具 | 权限 | 说明 |
| :--- | :--- | :--- |
| `get_site_info`、`search_entries` | 已认证 | 获取站点基础信息、全文搜索文章 |
| `list_entries`、`get_entry`、`create_entry`、`update_entry`、`delete_entry` | `entries:manage` | 文章与页面增删改查 |
| `list_media`、`upload_media`、`delete_media` | `media:upload` | 列出媒体与引用计数、通过 URL 或 base64 上传图片、删除/批量删除媒体 |
| `list_unexpected_media`、`delete_unexpected_media` | `site:manage` | 扫描与清理存储桶中未入库的孤立对象 |
| `list_comments`、`create_comment`、`update_comment`、`moderate_comment`、`delete_comment` | `comments:moderate` | 评论查看、创建/导入（跳过 Turnstile）、编辑、审核与删除 |
| `list_moments`、`create_moment`、`update_moment`、`delete_moment` | `moments:manage` | 动态管理（`list_moments` 仅需已认证） |
| `list_friends`、`create_friend`、`update_friend`、`delete_friend` | `friends:manage` | 友链增删改查 |
| `get_analytics_overview` | `site:manage` | 查看全站 PV/UV 访问概览 |

为了避免在对话中返回过长的数据，所有列表工具默认按 `limit=20, offset=0` 分页，`get_entry`、`list_moments` 和 `list_media` 默认省略 `renderedHtml`、`references` 与 `variants` 等大字段；按需传入 `includeRenderedHtml: true`、`includeReferences: true` 或 `includeVariants: true` 即可。

在调用 `create_entry` 或 `update_entry` 撰写技术文章时，AI 客户端还可以直接嵌入 ```` ```html live title="..." height="320" ```` 交互式图解组件，并复用 `--rin-*` 主题变量与 `window.rin` 桥接接口（详见 [用户使用手册](./user-handbook.md)）。仅 `admin` 角色可对单篇文章显式传入 `allowRawHtml: true` 跳过正文 HTML 消毒（默认 `false`）。

> [!TIP]
> 正在开发插件？可通过 `ctx.inject(["mcp"], ...)` 为自己的插件注册自定义 MCP 工具，详见 [功能模块与服务端](../plugins/module-development.md)。
