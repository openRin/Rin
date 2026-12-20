# 标签系统

`tags` 为文章提供多标签归类、前台标签云页（`/tags`）和标签归档页（`/tags/:slug`），并支持前后台按标签筛选。

**插件 ID**：`tags` · **默认启用**：是 · **后台入口**：无独立菜单（直接在文章编辑器内添加/移除） · **可选绑定**：无

- **免独立后台管理**：写作时在文章设置里输入标签即可自动创建与关联，无需提前建表或维护菜单。
- **自动过滤与多语言计数**：标签归档页与 `GET /api/v1/tags` 仅统计已发布且公开列出的文章，并遵循站点多语言回退设置。
- **零额外查询开销**：通过 `FastBatchContributor` 与 `ssr.extendPageBatch` 将标签加载合并进文章列表的单次 D1 批处理。


## 界面预览

![前台 /tags 标签云页面与文章计数](/screenshots/plugin-tags-public.webp)

## 后台使用与关键行为

1. **为文章添加标签**：在文章编辑器右侧/设置弹窗的 **标签** 输入框中添加标签（支持中文、日文与英文，自动进行 Unicode 安全 `slugify`）。
2. **筛选文章**：后台文章列表与公开接口均支持 `?tag=<slug>` 筛选。
3. **前台访问**：默认向导航栏注册 `/tags` 标签云页面；点击任意标签进入 `/tags/:slug` 归档页。若某标签下已无公开文章，将自动隐藏出公开标签云。

<details>
<summary>开发者参考（API、数据库表与主题契约）</summary>

### 能力与入口

- 入口：`server: ./src/server.ts`、`ssr: ./src/ssr.tsx`、`migrations: ./src/migrations.ts`（无 `admin` / `islands`）
- `ownedTables`：`["tags", "entry_tags"]`
- 订阅事件：`entry:write-batch`、`entry:hydrate-batch`、`entry:hydrate-batch-plan`、`public:entries-contributors`、`public:entry-contributors`、`entries:filter`、`sitemap:urls`
- MCP：不注册独立工具；通过 `entries` 的 `create_entry` / `update_entry` 传入 `tagSlugs` 读写。

### HTTP API

| 方法 | 路径 | 权限 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/tags` | 公开 | 返回 `{ items: TagDTO[] }`；支持可选 `?locale=`，带 `Cache-Control: public, max-age=15, s-maxage=60, stale-while-revalidate=300` |

启用后，`entries` 的以下接口自动支持标签：`GET /api/v1/entries?tag=<slug>`、`GET /api/v1/admin/entries?tag=<slug>`、`POST/PUT /api/v1/admin/entries`（`tagSlugs: string[]`）。

### 数据库表（`0001_init_tags.sql`）

- `tags`：`id`、`slug`（唯一索引 `tags_slug_unique`）、`name`、`created_at`。
- `entry_tags`：联合主键 `(entry_id, tag_id)`，外键级联删除；索引 `entry_tags_tag_idx (tag_id, entry_id)`。

### SSR 与主题契约

- 导航项：`/tags`（`order: 10`，键 `nav.tags`）。
- SSR 页面：`tags-index`（`/tags`）渲染 `theme.pages.Tags`，`tag-detail`（`/tags/:slug`）渲染 `theme.pages.TagDetail`；主题未实现时自动回退至 `theme.Layout`。自定义页面实现请参考 [主题开发指南](../plugins/theme-development.md)。
- 批次扩展：`ssr.extendPageBatch("entries")` 按 80 条分块加载 `state.tagsByEntry`；`extendPageBatch("entry")` 同一批次加载 `state.entryTags`。

</details>
