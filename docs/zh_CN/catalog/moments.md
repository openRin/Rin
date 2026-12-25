# 随笔动态

`moments` 是轻量级的短内容动态流（Microblog），适合发布日常想法、多语言短记与图片快照。

**插件 ID**：`moments` · **默认启用**：是 · **后台入口**：动态 · **可选绑定**：`TASK_QUEUE`（异步重编译）

- **宽屏 Markdown 编辑器**：独立的新建/编辑工作台，支持多语言随记译文与图片附件。
- **单表轻量读取**：默认正文、图片列表与多语言译文保存在同一张表，前台时间线一次查询即可渲染。
- **安全渲染与响应式图片**：HTML 自动经 `sanitizeRenderedHtml` 清洗，并联动 `media` 插件加载响应式变体与同步引用计数。


## 界面预览

![前台 /moments 随笔动态时间线（含图片展示）](/screenshots/plugin-moments-public.webp)

![后台随笔动态管理列表](/screenshots/plugin-moments-admin.webp)

## 后台使用

1. 前往 **管理后台 → 动态**，点击 **新建动态** 进入宽屏编辑器。
2. 编写 Markdown 内容、添加图片附件，并可按需切换语言标签页补充多语言译文。
3. 保存后自动刷新缓存纪元并同步至前台 `/moments` 时间线与 `sitemap.xml`。
4. 支持在动态列表页批量删除多条动态（非 `moments:manage:any` 权限仅可删除本人内容）。

<details>
<summary>开发者参考（API、MCP、Queue 与数据库表）</summary>

### 能力与入口

- 入口：`server: ./src/server.ts`、`ssr: ./src/ssr.tsx`、`admin: ./src/admin.ts`、`migrations: ./src/migrations.ts`（无 `islands`）
- `ownedTables`：`["moments"]`
- Queue 任务：`moments:compile`（按 `{ momentId }` 重编译主正文与全部译文并推进缓存纪元）、`moments:rerender-stale`（按批次重编译旧 `render_version` 动态及译文）
- 缓存作用域：应用 `cacheScopeMiddleware("moments")`，变更响应自动返回 `cacheEpoch`
- 关联事件：`sitemap:urls`（贡献 `/moments`）、`media:sync-references`（`refKind: "moment"`）、`admin:cache-notices`（提示旧版引擎动态待重渲染）

### HTTP API

| 方法 | 路径 | 权限 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/moments` | 公开 | 分页动态流（`limit` 默认 20 / 最大 50、`offset`、`locale`） |
| `GET` | `/api/v1/moments/:id` | 公开 | 单条动态详情 |
| `POST` | `/api/v1/moments` | `moments:manage:own` / `any` | 发布动态，清洗 HTML/媒体/译文并同步媒体引用 |
| `POST` | `/api/v1/moments/batch` | `moments:manage:own` / `any` | 批量删除动态 |
| `PATCH` | `/api/v1/moments/:id` | 作者或 `moments:manage:any` | 更新正文、媒体与译文 |
| `DELETE` | `/api/v1/moments/:id` | 作者或 `moments:manage:any` | 删除动态并清理 `media_references` |
| `GET` | `/api/v1/admin/moments/stale-renders` | `moments:manage:own` / `any` | 查询低于当前 `RENDER_VERSION` 的旧动态列表或汇总计数 |
| `POST` | `/api/v1/admin/moments/stale-renders/rerender` | `moments:manage:own` / `any` | 批量重新渲染旧动态（支持 `?background=1` 走队列后台任务） |

### MCP 工具

| 工具名称 | 变更操作 | 所需权限 | 说明 |
| :--- | :---: | :--- | :--- |
| `list_moments` | 否 | 公开 | 分页列出动态（最大 `limit: 50`） |
| `create_moment` | 是 | `moments:manage:own` / `any` | 发布新动态 |
| `update_moment` | 是 | `moments:manage:own` / `any` | 更新动态正文 |
| `delete_moment` | 是 | `moments:manage:own` / `any` | 删除动态 |

### 数据库表（`0001_init_moments.sql` – `0003_moment_render_version.sql` / `0018_moment_render_version.sql`）

- `moments`：`id`、`author_id`（外键级联）、`content_md`、`rendered_html`、`media_json`、`translations_json`、`render_version`（默认 `0`，用于追踪 Markdown 渲染引擎版本）、`created_at`、`updated_at`。
- 索引：`moments_created_at_idx (created_at)`、`moments_author_id_idx (author_id)`、`moments_render_version_idx (render_version, id)`。

### SSR 与后台路由

- 前台导航：`/moments`（`order: 20`）；页面加载最新 50 条动态，支持 `needsEnhancer` 按需启用代码/公式/Mermaid/灯箱；自定义主题方法见 [主题开发指南](../plugins/theme-development.md)。
- 后台路由：`/moments`（列表）、`/moments/new`（宽屏新建）、`/moments/:id`（编辑）。

</details>
