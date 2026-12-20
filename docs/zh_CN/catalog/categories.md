# 文章分类

`categories` 为 Rin 提供可选的多级树形文章分类、分类归档页与后台树形管理界面，适合需要清晰栏目层级的博客。

**插件 ID**：`categories` · **默认启用**：否（按需启用） · **后台入口**：分类 · **可选绑定**：无

- **多级树形与聚合统计**：同时返回扁平顺序列表与嵌套树，递归汇总每个节点及其全部子分类下的已发布文章数。
- **循环防护与平滑删除**：调整父级时内置祖先循环检测（返回 `400`）；删除节点时会清空文章关联并将直接子分类提升至原父级。
- **主题原生支持**：内置主题 **Rin Classic** 原生提供 `Categories` 与 `CategoryDetail` 页面模板，其他主题自动回退至 `theme.Layout`。
- **生态联动**：启用后自动接入 `sitemap.xml` 与 R2 静态页面缓存同步计划。


## 界面预览

![前台 /archive 归档与内容浏览视图](/screenshots/plugin-categories-public.webp)

## 启用与后台使用

1. 前往 **管理后台 → 功能模块**，启用 **文章分类（`categories`）**（未启用时不建表、不占用菜单）。
2. 打开 **管理后台 → 分类**，创建根分类或选择父级创建子分类，并调整排序权重（`sort_order`）。
3. 编辑文章时，可在文章设置中选择所属分类；文章详情与公开列表会自动展示分类信息与面包屑。
4. 前台自动注册 `/categories` 导航项以及 `/categories/:slug`（含 `/page/:page` 分页）归档页。

<details>
<summary>开发者参考（API、迁移与 SSR 契约）</summary>

### 能力与入口

- 入口：`server: ./src/server.ts`、`ssr: ./src/ssr.tsx`、`admin: ./src/admin.ts`、`migrations: ./src/migrations.ts`
- `ownedTables`：`["categories"]`
- 订阅事件：`entry:write-batch`、`entry:hydrate-batch-plan`、`public:entries-contributors`、`public:entry-contributors`、`entries:filter`、`sitemap:urls`

### HTTP API

| 方法 | 路径 | 权限 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/categories` | 公开 | 返回 `{ items, tree }` 及递归文章计数；支持可选 `?locale=` |
| `GET` | `/api/v1/categories/:slug` | 公开 | 返回 `{ category, ancestors, children, items, total }`，聚合子孙分类已发布文章 |
| `GET` | `/api/v1/admin/categories` | `entries:manage:own` / `any` | 后台树形管理与编辑器下拉列表 |
| `POST` | `/api/v1/admin/categories` | `entries:manage:any` | 创建分类并触发缓存刷新 |
| `PUT` | `/api/v1/admin/categories/:id` | `entries:manage:any` | 更新分类或父级（含循环检测） |
| `DELETE` | `/api/v1/admin/categories/:id` | `entries:manage:any` | 删除分类，清空文章 `category_id` 并上移直接子分类 |

### 数据库迁移（`src/migrations.ts`）

- `0001_init_categories.sql`：创建 `categories` 表及 `categories_parent_idx` / `categories_sort_idx`，并为 `entries` 添加可空外键列 `category_id`。
- `0002_category_perf_indexes.sql`：移除旧 `entries_category_idx`，新增两个部分索引以加速前台归档与统计：
  - `entries_category_public_feed_idx`：`(type, category_id, pinned DESC, pinned_at DESC, published_at DESC, id DESC) WHERE category_id IS NOT NULL AND status = 'published' AND listed = 1`
  - `entries_category_lookup_idx`：`(category_id, type) WHERE category_id IS NOT NULL`

### SSR 与主题契约

- 导航项：`/categories`（`order: 12`，键 `nav.categories`）。
- 页面：`categories-index`（`/categories`）优先调用 `theme.pages.Categories`；`category-detail`（`/categories/:slug` 与 `/categories/:slug/page/:page`）携带 `ancestors`、`children` 与分页文章列表，优先调用 `theme.pages.CategoryDetail`。**Rin Classic** 已原生实现这两个页面。

</details>
