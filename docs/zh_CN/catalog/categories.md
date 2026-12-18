# 文章分类

`categories` 为 Rin 提供可选的多级树形文章分类、分类归档页、后台树形管理界面与单篇文章归类能力。该模块默认关闭（`defaultEnabled: false`），站长可在后台模块中心按需启用。

## 架构概览

1. **按需启用与零侵入集成**：未启用时不创建 `categories` 表、不向后台或前台注入多余界面；启用后自动执行独立迁移，并通过 `entry:write-batch`、`entry:hydrate-batch-plan`、`entries:filter`、`public:entries-contributors`、`public:entry-contributors` 与 `sitemap:urls` 钩子接入 `entries`。
2. **树形聚合与循环防护**：
   - 公开与后台分类列表同时返回扁平顺序列表 `items` 与嵌套树结构 `tree`，并递归汇总每个节点及其子孙分类的文章计数。
   - 编辑分类父级时内置祖先循环检测（`400`），防止节点指向自身或自身后代；删除分类时在同一批处理中清空文章关联并将直接子分类平滑提升至被删除节点的父级。
3. **静态页面加速与站点地图联动**：启用后自动注册导航项 `/categories`、SSR 页面 `/categories` 与 `/categories/:slug`，并同步纳入 `sitemap.xml` 与 R2 静态页面缓存计划。

## 清单与能力声明

| 清单字段 | 值 |
| :--- | :--- |
| `id` | `categories` |
| `defaultEnabled` / `locked` | `false` / `false` |
| `ownedTables` | `["categories"]` |
| 入口文件 | `server: ./src/server.ts`、`ssr: ./src/ssr.tsx`、`admin: ./src/admin.ts`、`migrations: ./src/migrations.ts` |
| `serverCapabilities.routes` | `["/v1/categories", "/v1/admin/categories"]` |
| `serverCapabilities.publicReadRoutes` | `["/v1/categories"]` |
| `serverCapabilities.events` | `["entry:write-batch", "entry:hydrate-batch-plan", "public:entries-contributors", "public:entry-contributors", "entries:filter", "sitemap:urls"]` |

## HTTP API

| 方法 | 路径 | 权限 / 鉴权 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/categories` | 公开 | 返回 `{ items, tree }` 及递归汇总的已发布公开文章数；支持可选 `?locale=` |
| `GET` | `/api/v1/categories/:slug` | 公开 | 返回 `{ category, ancestors, children, items, total }`，聚合展示当前分类及全部子孙分类下的分页已发布文章 |
| `GET` | `/api/v1/admin/categories` | `entries:manage:own` 或 `entries:manage:any` | 返回后台管理与编辑器选择器使用的分类列表与树结构 |
| `POST` | `/api/v1/admin/categories` | `entries:manage:any` | 创建分类（校验 `slug` 与 `parentId`，触发全站缓存刷新） |
| `PUT` | `/api/v1/admin/categories/:id` | `entries:manage:any` | 更新分类信息或调整父级（含循环检测，触发全站缓存刷新） |
| `DELETE` | `/api/v1/admin/categories/:id` | `entries:manage:any` | 删除分类，清空已关联文章的 `category_id` 并将子分类上移至原父级 |

## 数据库表与迁移

迁移文件：`src/migrations.ts`（`0001_init_categories.sql`）。创建 `categories` 表及 `parent_id` / `sort_order` 索引，并为 `entries` 表添加可空外键列 `category_id` 与索引 `entries_category_idx`。

## SSR 页面与主题契约

- **导航项**：启用后注册 `/categories`（`order: 12`，文案键 `nav.categories`）。
- **SSR 页面**：
  - `categories-index`（`/categories`）：优先调用 `theme.pages.Categories`，缺失时回退至 `theme.Layout` 默认列表。
  - `category-detail`（`/categories/:slug` 与 `/categories/:slug/page/:page`）：携带面包屑祖先列表 `ancestors`、直属子分类 `children` 与分页文章列表，优先调用 `theme.pages.CategoryDetail`。
