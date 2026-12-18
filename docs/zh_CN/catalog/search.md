# 全文搜索

`search` 为 Rin 提供基于 Cloudflare D1 FTS5（`unicode61` 分词）的多语言全文检索能力，支持对中文/日文等 CJK 子串自动降级到 `LIKE` 精确子串匹配，并通过零框架客户端 Island、公开 REST API、MCP 工具与 `search` DI 服务统一对外提供检索能力。

## 架构概览

1. **事件驱动的 FTS5 实时同步**：监听 `entries` 的 `entry:after-create`、`entry:after-update`、`entry:after-delete` 与 `entry:after-batch` 事件，自动同步或清理 `entries_fts` 虚表（未发布或已删除文章不会留在索引中）。当 `entries` 的 Queue 异步编译生成 `plain_text` 后，也会自动回填 `entries_fts.plain_text`。
2. **FTS5 优先 + `LIKE` 无缝降级**：
   - `sanitizeFtsQuery()` 会过滤 FTS5 语法特殊符号与布尔关键字（`AND`、`OR`、`NOT`、`NEAR`），最多保留 8 个词元并转换为 `"<token>"*` 前缀查询。
   - 优先使用 `entries_fts MATCH ?` 按"当前/目标语言优先 + `bm25(entries_fts)` 相关性"排序并调用 `snippet()` 生成高亮摘要；当词元为空、FTS5 命中 0 条（常见于 CJK 非空格分词子串）或异常时，自动无缝回退到 `entry_translations` 的 `LIKE ... ESCAPE '\'` 子串检索，最后按 `entryId` 去重保留首选语言版本。
3. **边缘缓存友好**：`worker-hooks.ts` 通过 `queryParamCacheRoutes: { "/search": ["q"] }` 声明将 `?q=` 纳入 `/search` 页面缓存键。

```text
plugins/search/
├── rin-plugin.json
└── src/
    ├── server.ts            # 服务端入口、提供 search DI 服务、监听 entry:after-* 同步索引
    ├── server/
    │   ├── routes.ts        # GET /v1/search（60/60s 限流、FTS5 + LIKE 降级、去重分页）
    │   ├── fast-search.ts   # sanitizeFtsQuery、escapeLikePattern 与 searchEntriesFast
    │   └── mcp-tools.ts     # search_entries MCP 工具
    ├── migrations.ts        # 0001_init_search.sql（FTS5 虚表 entries_fts）
    ├── ssr.tsx              # /search SSR 页面、导航项与 Search Island 渲染
    └── island.ts            # Search Island（280ms 防抖、竞态序号保护、结果卡片渲染）
```

## 清单与能力声明

| 清单字段 | 值 |
| :--- | :--- |
| `id` | `search` |
| `defaultEnabled` / `locked` | `true` / `false` |
| `ownedTables` | `["entries_fts"]` |
| 入口文件 | `server: ./src/server.ts`、`ssr: ./src/ssr.tsx`、`migrations: ./src/migrations.ts`（无 `admin`） |
| `islands` | `{ "Search": "./src/island.ts" }` |
| `serverCapabilities.routes` | `["/v1/search"]` |
| `serverCapabilities.publicReadRoutes` | `["/v1/search"]` |
| `serverCapabilities.events` | `["entry:after-create", "entry:after-update", "entry:after-delete", "entry:after-batch"]` |
| `serverCapabilities.services` | `["mcp"]` |
| 服务端 DI | `inject: { required: ["db", "router"], optional: ["mcp"] }`；对外提供 `ctx.provide("search", { search })` |
| SSR DI `inject` | `["ssr"]` |

## HTTP API 与 MCP 工具

### HTTP API

| 方法 | 路径 | 权限 / 鉴权 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/search` | 公开（限流 60 次/60s） | 参数：`q`（查询词）、`locale`（可选优先语言）、`limit`（默认 20，最大 50）、`offset`；返回 `{ query, items: SearchHitDTO[], total }` |

### MCP 工具

| 工具名称 | 变更操作 | 所需权限 | 说明 |
| :--- | :---: | :--- | :--- |
| `search_entries` | 否 | 公开（无特殊权限） | 按 `q`、`locale`、`limit`（最大 50）、`offset` 全文检索已发布文章 |

## 数据库表与迁移

迁移文件：`src/migrations.ts`（`0001_init_search.sql`）。在后台 Purge 清理该插件时，宿主自动删除 `entries_fts` 虚表。

### `entries_fts`（SQLite FTS5 Virtual Table）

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

- `entry_id` 与 `locale` 标记为 `UNINDEXED`，仅用于与 `entries` / `entry_translations` 关联过滤。
- `title`、`summary` 与 `plain_text` 参与 FTS5 全文倒排索引及 `bm25()` 权重计算。

## SSR 页面、Island 与主题契约

- **导航项**：向主导航注册 `/search`（`order: 80`，文案键 `nav.search`）。
- **SSR 页面（`search`）**：匹配 `/search`，从 URL 提取 `initialQuery = url.searchParams.get("q") ?? ""`，通过 `renderIsland({ name: "Search", props: { locale, defaultLocale, initialQuery } })` 生成客户端搜索岛，并作为 `slots.searchIsland` 传入 `theme.pages.Search`（未实现时回退至 `theme.Layout` 默认容器）。
- **客户端 Island（`Search` → `src/island.ts`）**：
  - 零 Vue 原生 DOM 实现，输入框内置 `280ms` 防抖与递增 `requestSeq` 序号以防慢请求覆盖新结果。
  - 若 URL 携带 `?q=...`，挂载后立即发起一次 `/api/v1/search` 查询并渲染带类型徽标、语言标签、发布日期和摘要片段的结果卡片。

## 扩展点与代码示例

`search` 通过内核 DI 注册了 `search` 服务，任何服务端插件都可以通过 `ctx.inject(["search"], ...)` 在零 HTTP 开销的前提下直接执行站内检索。

### 示例 1：在服务端插件中可选注入 `search` 服务（如相关文章推荐）

```ts
import { defineServerPlugin } from "@openrin/plugin-kernel/server";

export default defineServerPlugin({
  id: "related-posts",
  name: "Related Posts",
  inject: { required: ["router"], optional: ["search"] },
  apply(ctx) {
    const router = ctx.require("router");

    ctx.inject(["search"], (sCtx) => {
      const searchSvc = sCtx.require("search");
      sCtx.onDispose(
        router.get("/v1/related", async (c) => {
          const keyword = c.req.query("q") ?? "";
          const hits = await searchSvc.search(keyword, { locale: "zh-CN", limit: 5 });
          return c.json({ items: hits });
        }),
      );
    });
  },
});
```

### 示例 2：在自定义主题中定制搜索页布局

```tsx
/** @jsxImportSource @openrin/jsx */
import type { RinTheme } from "@openrin/theme-sdk";

export const theme: RinTheme = {
  // ...Layout 与其他页面
  pages: {
    Search({ model, slots, render }) {
      const Layout = theme.Layout;
      return (
        <Layout site={model.site} render={render} headerActions={slots.headerActions} title="Search">
          <section class="custom-search-shell">{slots.searchIsland}</section>
        </Layout>
      );
    },
  },
};
```
