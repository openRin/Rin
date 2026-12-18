# 标签系统

`tags` 为 Rin 提供文章标签分类、标签云目录页、标签归档页以及前后台按标签筛选能力。它是"零侵入式扩展 `entries`"的典范插件——自身不侵入 `entries` 源码，而是完全通过事件钩子与 `FastBatchContributor` 在单次 D1 批次内完成标签写入、水合与过滤。

## 架构概览

1. **原子化标签写入**：监听 `entry:write-batch`，对文章提交的 `tagSlugs` 做 Unicode 安全的 `slugify` 规范化，并将 `INSERT OR IGNORE INTO tags` 与 `entry_tags` 关联语句直接追加到 `entries` 的单次 `db.batch()` 事务中。
2. **零额外往返的水合与过滤**：
   - 后台列表/详情通过 `entry:hydrate-batch-plan` 与 `entries:filter` 附带加载 `tagSlugs` 并支持 `?tag=` 过滤。
   - 公开 API 与 SSR 页面通过 `public:entries-contributors`、`public:entry-contributors` 以及 `ssr.extendPageBatch("entries" | "entry")` 注入 `tagsEntriesContributor` / `tagsEntryContributor`，在首轮或次轮 D1 批次中批量填充 `tagsByEntry`、`entryTags` 与 `matchedTag`。
3. **无独立 Admin 入口**：标签的增删改直接复用文章编辑器中的 `tagSlugs` 字段，无需单独的后台菜单或前端 Island。

```text
plugins/tags/
├── rin.plugin.json
└── src/
    ├── server.ts                  # 服务端插件入口、7 个事件监听与 /v1/tags 懒加载路由
    ├── server/
    │   ├── routes.ts              # GET /v1/tags 标签列表与多语言计数逻辑
    │   └── contributors.ts        # tagsEntriesContributor 与 tagsEntryContributor（FastBatchContributor）
    ├── migrations.ts              # 0001_init_tags.sql
    └── ssr.tsx                    # /tags 与 /tags/:slug 页面、导航项与 entries/entry 批次扩展
```

## 清单与能力声明

| 清单字段 | 值 |
| :--- | :--- |
| `id` | `tags` |
| `defaultEnabled` / `locked` | `true` / `false` |
| `ownedTables` | `["tags", "entry_tags"]` |
| 入口文件 | `server: ./src/server.ts`、`ssr: ./src/ssr.tsx`、`migrations: ./src/migrations.ts`（无 `admin` / `islands`） |
| `serverCapabilities.routes` | `["/v1/tags"]` |
| `serverCapabilities.publicReadRoutes` | `["/v1/tags"]` |
| `serverCapabilities.events` | `["entry:write-batch", "entry:hydrate-batch", "entry:hydrate-batch-plan", "public:entries-contributors", "public:entry-contributors", "entries:filter", "sitemap:urls"]` |
| 服务端 DI `inject` | `["db", "router"]` |
| SSR DI `inject` | 必需：`["ssr"]`；可选：`["ssrMedia"]` |

## HTTP API 与 MCP 工具

### HTTP API

| 方法 | 路径 | 权限 / 鉴权 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/tags` | 公开 | 返回所有关联了已发布公开文章的标签及文章计数 `{ items: TagDTO[] }`；支持可选 `?locale=`，并根据 `i18n.config` 的 `showUntranslatedInList` / `defaultLocale` 决定是否按语言过滤计数（`Cache-Control: public, max-age=15, s-maxage=60, stale-while-revalidate=300`） |

此外，启用 `tags` 后，以下由 `entries` 提供的接口会自动支持标签能力：
- `GET /api/v1/entries?tag=<slug>`：按标签筛选公开文章列表。
- `GET /api/v1/admin/entries?tag=<slug>`：按标签筛选后台文章列表（通过 `entries:filter`）。
- `POST /api/v1/admin/entries` 与 `PUT /api/v1/admin/entries/:id`：接受 `tagSlugs: string[]` 自动建标签并关联。

### MCP 工具

`tags` 本身不注册独立 MCP 工具；AI 代理可直接通过 `entries` 提供的 `create_entry` / `update_entry` 的 `tagSlugs` 参数读写标签。

## 数据库表与迁移

迁移文件：`src/migrations.ts`（`0001_init_tags.sql`）。在后台 Purge 清理该插件时，宿主自动删除 `tags` 与 `entry_tags`。

### `tags`

| 列名 | 类型与约束 | 说明 |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | 标签 ID |
| `slug` | `TEXT NOT NULL`（唯一索引 `tags_slug_unique`） | 规范化 URL Slug |
| `name` | `TEXT NOT NULL` | 标签显示名称 |
| `created_at` | `TEXT NOT NULL` | 创建时间 |

### `entry_tags`

| 列名 | 类型与约束 | 说明 |
| :--- | :--- | :--- |
| `entry_id` | `INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE` | 文章 ID |
| `tag_id` | `INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE` | 标签 ID（联合主键 `(entry_id, tag_id)`） |
| `created_at` | `TEXT NOT NULL` | 关联创建时间 |

索引：`entry_tags_tag_idx (tag_id, entry_id)`。

## SSR 页面、批次扩展与主题契约

- **导航项**：向主导航注册 `/tags`（`order: 10`，文案键 `nav.tags`）。
- **页面批次扩展**：
  - `ssr.extendPageBatch("entries", ...)`：当传入 `tagSlug` 时注入 SQL `WHERE` 过滤条件与 `matchedTag` 校验查询，并按 80 条分块批量加载 `state.tagsByEntry`。
  - `ssr.extendPageBatch("entry", ...)`：利用 `subQuery` 与 `bindArgs` 在同一 D1 批次中查询单篇文章的 `state.entryTags`。
- **SSR 页面**：
  - `tags-index`（匹配 `/tags`）：统计各标签下的公开文章数，优先调用主题的 `theme.pages.Tags({ model: { site, tags }, slots, render })`；若主题未实现该页面，则回退至使用 `theme.Layout` 渲染的默认标签云。
  - `tag-detail`（匹配 `/tags/:slug`）：调用 `fetchPublishedEntriesBatchFast`（同时接入可选 `ssrMedia.fetchVariants`），标签不存在时返回 `null` 触发 404；优先渲染 `theme.pages.TagDetail({ model: { site, tagSlug, tagName, entries }, slots, render })`，并提供默认回退视图。

## 扩展点与代码示例

第三方插件若想实现类似标签的"分类/专栏/合集"功能，或希望在主题中定制标签页，可参考以下模式：

### 示例 1：仿照 `tags` 编写 `FastBatchContributor` 为文章列表挂载关联数据

```ts
import type { FastBatchContributor } from "@openrin/blog-core/fast-reader";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";

const categoryEntriesContributor: FastBatchContributor = {
  buildStatements(session, ctx) {
    const ids = ctx.entryIds ?? [];
    if (ids.length === 0) return [];
    const placeholders = ids.map(() => "?").join(", ");
    return [
      session
        .prepare(`SELECT entry_id, category_slug FROM entry_categories WHERE entry_id IN (${placeholders})`)
        .bind(...ids),
    ];
  },
  parseResults(results, offset, state) {
    const rows = (results[offset]?.results ?? []) as Array<{ entry_id: number; category_slug: string }>;
    (state as Record<string, unknown>).categoryByEntry = new Map(
      rows.map((r) => [r.entry_id, r.category_slug]),
    );
    return 1;
  },
};

export default defineServerPlugin({
  id: "categories",
  name: "Categories",
  apply(ctx) {
    ctx.on("public:entries-contributors", (list) => [...list, categoryEntriesContributor]);
  },
});
```

### 示例 2：在自定义主题中覆盖标签归档页

```tsx
/** @jsxImportSource @openrin/jsx */
import type { RinTheme } from "@openrin/theme-sdk";

export const theme: RinTheme = {
  // ...Layout 与其他页面
  pages: {
    Tags({ model, render, slots }) {
      const Layout = theme.Layout;
      return (
        <Layout site={model.site} render={render} headerActions={slots.headerActions} title="Tags">
          <ul>
            {model.tags.map((tag) => (
              <li key={tag.slug}>
                <a href={`/tags/${tag.slug}`}>#{tag.name} ({tag.count ?? 0})</a>
              </li>
            ))}
          </ul>
        </Layout>
      );
    },
  },
};
```
