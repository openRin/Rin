# 文章与页面

`entries` 是 Rin 的核心内容插件，负责统一的多语言文章（`post`）生命周期管理（同时向下兼容历史 `type='page'` 页面路由 `/:slug`）、密码保护、异步渲染、订阅源与 AI 翻译。

**插件 ID**：`entries` · **默认启用**：是（核心锁定，不可禁用） · **后台入口**：文章 · **可选绑定**：`ai`、`TASK_QUEUE`

- **多语言与异步编译**：保存时单批次原子写入并投递 Cloudflare Queue 编译与清洗 HTML（支持代码高亮、KaTeX、Mermaid 与图片灯箱）。
- **单篇密码保护**：可为任意文章设置阅读密码与提示文案，前台通过无闪烁客户端解锁岛验证（含限流与作者/管理员免密直看）。
- **置顶排序与定时发布**：支持按 `pinned_at` 精确控制多篇置顶文章顺序，并支持设定未来 `published_at` 定时公开。
- **订阅与 SEO**：自动生成 `/rss.xml`、`/atom.xml`、`/feed.json` 与 `/sitemap.xml`（仅多语言条目输出 `hreflang`，内置 `/sitemap.xsl` 浏览器可读样式；受保护文章在 Feed 中仅输出提示文案）。
- **AI 翻译**：在「设置 → AI 配置」填写模型凭据后，支持编辑器实时翻译与批量多语言翻译。


## 界面预览

![文章编辑器：分栏 Markdown 实时预览与多语言切换](/screenshots/admin-editor.webp)

![前台文章阅读详情页排版效果](/screenshots/article-reading.webp)

## 后台使用与关键行为

1. **写作与管理**：在 **管理后台 → 文章** 新建或编辑内容；支持按更新时间（默认）、创建日期或发布日期排序（置顶文章始终排在最前），并支持批量发布、取消发布、置顶/取消置顶与删除。可在 **文章设置** 中指定、修改或清除自定义发布时间（设为未来时间时，到达该时间前公开页面不会展示）。顶部导航菜单已与页面解耦，统一在 **站点设置 → 导航菜单** 中配置。
2. **密码保护文章**：在文章设置弹窗中填写 `password`（保存后自动以 `scrypt` 哈希存储）与可选 `passwordHint`。
   - 读者访问详情页时仅看到提示与密码框，不会泄露正文 HTML。
   - 输入正确密码后通过 `POST /api/v1/entries/:slug/unlock` 校验（每 IP + 文章 10 次 / 60 秒限流）并解锁正文；解锁状态保存在浏览器本地，作者本人或管理员登录状态下支持自动解锁。
3. **升级历史渲染产物与可选自动封面**：当 Markdown 渲染器版本升级后，可在后台「设置 → 展示与阅读」检测并批量重渲染过期译文（`stale-renders/rerender`）。同一页面也提供默认关闭的 **未设置封面时自动使用正文首图**（`autoCoverFromContent`）开关：开启后保存未设置封面的文章会自动提取正文中第一张安全图片作为封面（手动移除已有封面仍会生效，且不影响归档导入 `#615`）。
4. **原始 HTML 模式（仅管理员）**：默认所有文章与页面均经过严格 HTML/CSS 消毒（保留安全的 `<style>` 块，剥离 `<script>`/`on*`/表单交互标签）；仅站点管理员可在文章设置中显式开启 `allowRawHtml`，或在文章列表多选栏的「更多」菜单中批量开启/关闭（开启需二次确认，切换后自动通过后台队列重新编译全部译文），以原样渲染受信任的完整 HTML/CSS/JS（编辑器预览自动运行在无 `allow-same-origin` 的隔离沙箱 `<iframe>` 中，RSS/Atom/JSON Feed 仍自动消毒，非管理员无法启用、编辑或回滚此类条目；导入器默认保持关闭）。交互式小组件仍建议优先使用 ```` ```html live ```` 沙箱围栏。
5. **通知联动**：首次发布或草稿转发布时自动触发 `entry.published` 通知事件（内置四语言模板）。

<details>
<summary>开发者参考（HTTP API、MCP、数据库迁移与事件钩子）</summary>

### 架构与能力声明

- `ownedTables`：`["entries", "entry_translations"]`
- 入口：`server`、`migrations`、`ssr`、`admin`、`styles`、`islands: { EntryAdminActions, entry-unlock }`
- Queue 任务：`entries:compile-translation`（编译清洗单条译文；超过 `96,000` 字节时经 `useStoredHtml: true` 读取）、`ai-translate-entry`（单篇 AI 翻译）
- `entry-unlock` Island：绑定 `submit` 监听器前禁止任何 `await`，密码输入框不设 `name="password"` 以防预水合 GET 泄露；解锁成功后派发 `rin:prose-unlocked` 事件触发前端增强。
- 用户删除保护：监听 `user:before-delete`，阻止删除仍拥有文章的用户。
- 系统设置段：`id: "ai"`（存储键 `ai.config`，`apiKey` 自动脱敏）。

### HTTP API

| 方法 | 路径 | 权限 / 鉴权 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/entries` | 公开 | 分页查询已发布列表（`type`、`tag`、`locale`、`limit` 默认 20 / 最大 50、`offset`） |
| `GET` | `/api/v1/entries/:slug` | 公开 | 查询单篇详情；受保护文章仅返回提示与解锁占位 |
| `POST` | `/api/v1/entries/:slug/unlock` | 公开（10 次/60s 限流） | 校验 `password`（或作者/管理员 `autoUnlock`），返回解锁后的正文、`toc` 与 `features`；响应附加 `setCacheScope(c, "none")` + `skipD1Bookmark(c)` |
| `GET` | `/rss.xml`、`/atom.xml`、`/feed.json`、`/sitemap.xml`、`/sitemap.xsl` | 公开 | 由 `worker-hooks.ts` 的 `metaExtraRoutes` 挂载（Feed 支持语言前缀变体） |
| `GET` | `/api/v1/admin/entries` | `entries:manage:own` / `any` | 后台文章列表；支持 `type`、`status`、`sort`（`updated` 默认 / `created` / `published`）及插件 `entries:filter` 参数 |
| `GET` | `/api/v1/admin/entries/:id` | 作者或 `entries:manage:any` | 获取详情与全部译文；传 `includeRenderedHtml=0` 可省去编译 HTML |
| `POST` | `/api/v1/admin/entries` | `entries:manage:own` | 创建文章（支持 `password`/`passwordHint`），异步入队编译 |
| `PUT` | `/api/v1/admin/entries/:id` | 作者或 `entries:manage:any` | 全量更新（正文未变跳过编译；触发 `entry:before-update` 与 `entry:write-batch`） |
| `PATCH` | `/api/v1/admin/entries/:id` | 作者或 `entries:manage:any` | 快捷切换 `pinned`（同步维护 `pinned_at`）或 `listed` |
| `DELETE` | `/api/v1/admin/entries/:id` | 作者或 `entries:manage:any` | 删除文章并触发 `media:sync-references` 与 `entry:after-delete` |
| `POST` | `/api/v1/admin/entries/batch` | `entries:manage:own` / `any` | 批量执行 `publish` / `unpublish` / `pin` / `unpin` / `enableRawHtml` / `disableRawHtml` / `delete`（后两项原始 HTML 操作仅管理员可用，并异步重编译全部译文） |
| `GET` / `POST` | `/api/v1/admin/entries/stale-renders`、`/rerender` | `entries:manage:own` / `any` | 查询并分批（默认 10，范围 1..25）重新渲染过期译文 |
| `POST` | `/api/v1/admin/entries/:id/ai-summary` | 作者或 `entries:manage:any` | 触发 AI 摘要（异步入队 `ai-summary` 或同步事件 `ai-summary:generate`） |
| `GET` / `POST` | `/api/v1/admin/entries/translate-batch*` | `entries:manage:own` / `any` | 批量 AI 翻译（Queue 或浏览器步进模式）与状态/取消接口 |
| `POST` | `/api/v1/admin/ai/translate` | `admin` / `author` | 实时翻译 Markdown 正文或文本块 |

### MCP 工具

| 工具名称 | 变更操作 | 所需权限 | 说明 |
| :--- | :---: | :--- | :--- |
| `list_entries` | 否 | `entries:manage:own` / `any` | 分页列出文章或页面（支持 `sort`：`updated`/`created`/`published`，最大 `limit: 100`） |
| `get_entry` | 否 | `entries:manage:own` / `any` | 按 ID 获取详情；按需返回 `renderedHtml`/`toc` |
| `create_entry` | 是 | `entries:manage:own` / `any` | 创建文章或页面，支持完整 `translations` 或简写 `title` + `contentMd` |
| `update_entry` | 是 | `entries:manage:own` / `any` | 合并更新指定字段或译文 |
| `delete_entry` | 是 | `entries:manage:own` / `any` | 按 ID 删除文章或页面 |

### 数据库迁移（`src/migrations.ts`）

- `0001_init_entries.sql`：创建 `entries`、`entry_translations` 及基础索引。
- `0002_entry_password.sql`：为 `entries` 增加 `password_hash` 与 `password_hint` 列。
- `0003_entry_pinned_at.sql`：为 `entries` 增加 `pinned_at` 列并回填已有置顶记录。
- `0004_entries_perf_indexes.sql`：替换旧索引为高性能覆盖索引与部分索引，并创建视图 `v_public_listed_entries`：
  - `entries_public_feed_idx`：`(type, pinned DESC, pinned_at DESC, published_at DESC, id DESC) WHERE status = 'published' AND listed = 1`
  - `entries_admin_order_idx`：`(pinned DESC, pinned_at DESC, updated_at DESC, id DESC)`
  - `entries_admin_type_status_order_idx`：`(type, status, pinned DESC, pinned_at DESC, updated_at DESC, id DESC)`
  - `entry_translations_entry_order_idx`：`(entry_id, sort_order, id, locale)`
- `0005_entry_embeds.sql`：创建 `entry_embeds` 嵌入索引表。
- `0006_entry_raw_html.sql`：为 `entries` 增加 `allow_raw_html` 列（默认 `0`）。

### SSR 与生命周期事件（`@openrin/blog-core/events`）

- SSR 页面：`entries:home`（`/`、`/page/:page`）、`entries:archive`（`/archive`）、`entries:detail`（`/post/:slug`、`/:slug`，priority `-100`）；Live Fragment：`site:stats`（`maxAge: 30`）。
- 编辑器对外插槽：`editor:header-actions`（如 `revisions`，传入 `entryId`、`locale`、`reloadEntry`、`pluginMeta`、`setPluginMeta` 等）、`editor:actions`（如 `ai-summary`）、`editor:meta`（传入 `entryId`、`slug`、`type`、`status`、`tagsText`、`categoryId`、`currentTranslation`、`pluginMeta`、`setPluginMeta`；`pluginMeta` 状态持久化于编辑页，关窗不丢失）。
- `pluginMeta` 受控透传：`UpsertEntrySchema` 接受可选的 `pluginMeta` 映射（最多 `32` 个命名空间、最大嵌套深度 `16`、总 JSON 不超过 `64 KB`、递归禁止原型污染键），并透传给 `entry:write-batch`、`entry:after-create` 与 `entry:after-update`（如需显式删除服务端最后一个键，请传入 `null` 而非 `undefined`）；`EntrySummaryDTO` 与 `EntryDetailDTO` 支持通过 `setEntryPluginMeta` 输出公开插件元数据（受保护文章会自动省略 `pluginMeta`）。

| 事件名 | 调用模式 | 说明 |
| :--- | :--- | :--- |
| `entries:filter` | `serial` | 为后台列表追加 SQL `WHERE` 条件 |
| `entry:before-update` | `serial` | 更新前触发（携带 `previousTranslations` / `nextTranslations` 与 `statements`，供 `revisions` 留存快照） |
| `entry:write-batch` | `serial` | 在同一 `db.batch()` 中追加关联写入。除 `body` 和可选的 `pluginMeta` 外，更新时还会传入已知的原分类 ID（`previousCategoryId`）。 |
| `entry:hydrate-batch-plan` | `serial` | 在后台查询的同一 `db.batch()` 中批量回填扩展字段（可写入 `pluginMeta`） |
| `public:entries-contributors` / `public:entry-contributors` | `waterfall` | 向公开列表/详情追加 `FastBatchContributor` |
| `entry:after-create` / `entry:after-update` / `entry:after-delete` | `parallel` | 单篇变更后的异步副作用钩子 |
| `entry:after-publish` | `parallel` | 首次发布或草稿转发布时触发 |
| `entry:after-batch` | `parallel` | 批量操作完成后触发（携带 `{ db, action, entryIds }`） |

</details>
