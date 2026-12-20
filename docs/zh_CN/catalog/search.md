# 全文搜索

`search` 基于 Cloudflare D1 FTS5 为站内文章提供免第三方服务的快速全文检索，并对中/日文等非空格分词查询自动降级至 `LIKE` 子串匹配。

**插件 ID**：`search` · **默认启用**：是 · **后台入口**：无（全自动同步索引） · **可选绑定**：`rateLimiter`、`TASK_QUEUE`

- **实时自动索引**：文章创建、更新、删除或批量变更后自动同步 `entries_fts`；批量变更超过 **40** 篇时自动切分投递 Queue 异步同步。
- **FTS5 + CJK 降级**：优先使用 `bm25()` 相关性排序与高亮摘要，命中为 0 或遇非空格分词时无缝回退 `LIKE`。
- **分页搜索页**：`/search` 支持每页 **20** 条分页结果、280ms 输入防抖与竞态保护。
- **多语言去重**：同一篇文章多个语言版本同时命中时，自动保留当前/首选语言结果。


## 界面预览

![前台 /search 全文搜索结果页（支持多语言检索）](/screenshots/plugin-search-public.webp)

## 前台使用与范围说明

- 访客可通过导航栏进入 `/search` 页面（支持直接访问 `/search?q=关键词` 并纳入边缘缓存键 `queryParamCacheRoutes`）。
- 检索范围：**已发布且公开列出的文章（标题、摘要与正文纯文本）**；草稿、未列出内容与随笔动态不会出现在搜索结果中。
- 无需任何后台设置；启用即自动建立并维护索引。

<details>
<summary>开发者参考（API、MCP、Queue 与 DI 服务）</summary>

### 能力与入口

- 入口：`server: ./src/server.ts`、`ssr: ./src/ssr.tsx`、`styles: ./src/styles.less`、`migrations: ./src/migrations.ts`、`islands: { Search: ./src/island.ts }`
- `ownedTables`：`["entries_fts"]`
- 监听事件：`entry:after-create`、`entry:after-update`、`entry:after-delete`、`entry:after-batch`
- Queue 任务：`search:sync-fts-batch`（当 `entry:after-batch` 的 `entryIds.length > 40` 且绑定 `TASK_QUEUE` 时，按每批 `40` 条入队同步）
- DI 服务：对外提供 `search`（`{ search(query, { locale, limit }) }`），供其他服务端插件零 HTTP 开销调用。

### HTTP API 与 MCP

| 类型 | 名称 / 路径 | 权限 / 限流 | 说明 |
| :--- | :--- | :--- | :--- |
| HTTP | `GET /api/v1/search` | 公开（60 次/60s 限流） | 参数 `q`、`locale`、`limit`（默认 20，最大 50）、`offset`；返回 `{ query, items, total }` |
| MCP | `search_entries` | 公开只读 | 参数 `q`、`locale`、`limit`（最大 50）、`offset` |

### 数据库虚表（`0001_init_search.sql`）

```sql
CREATE VIRTUAL TABLE IF NOT EXISTS entries_fts USING fts5(
  entry_id UNINDEXED,
  locale UNINDEXED,
  title,
  summary,
  plain_text,
  tokenize='unicode61'
);
```

### SSR 与 Island

- 导航项：`/search`（`order: 80`，键 `nav.search`）。
- 页面 `/search` 渲染 `Search` Island（传入 `locale`、`defaultLocale`、`initialQuery`）并作为 `slots.searchIsland` 注入 `theme.pages.Search`。
- 客户端防抖 `280ms`，使用递增 `requestSeq` 防止旧响应覆盖新结果。

</details>
