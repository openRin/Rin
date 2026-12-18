# 文章与页面

`entries` 是 Rin 的核心锁定内容插件，提供统一的多语言文章（`post`）全生命周期管理（同时向下兼容并展示历史 `type='page'` 条目及其 `/:slug` 访问路径）：包括文章 CRUD、批量状态操作、Cloudflare Queue 异步 Markdown 编译与 HTML 清洗、RSS/Atom/JSON Feed、多语言 Sitemap，以及基于 Workers AI 或 OpenAI 兼容接口的单篇/批量 AI 翻译。顶部导航栏已与文章解耦，统一在后台「站点设置 → 导航菜单」中显式配置。

## 架构概览

`entries` 严格遵循"写入轻量化、重计算进 Queue、读取单批次"的边缘设计：

1. **写入与异步编译**：创建或更新文章时，Worker 将 `entries`、`entry_translations` 以及其他插件注入的 `entry:write-batch` 语句合并为单次 D1 `db.batch()` 原子写入，随后将 `entries:compile-translation` 任务投入 Cloudflare Queue 进行 `sanitizeRenderedHtml`、TOC 提取、特性检测（代码/数学/Mermaid/图片）和纯文本提取（并尽力回填 `entries_fts.plain_text`）。若客户端预渲染 HTML 超过 `96,000` 字节（`MAX_INLINE_QUEUE_HTML_BYTES`），将先落库再由 Queue 通过 `useStoredHtml: true` 读取清洗。
2. **高速批量读取**：前台 SSR 页面（首页、归档页、文章/页面详情页）与公开 API 均调用 `@openrin/blog-core` 的 `fetchPublishedEntriesBatchFast` / `fetchEntryPageFast`，通过 `public:entries-contributors`、`public:entry-contributors` 与 SSR `extendPageBatch` 机制允许 `tags`、`media`、`comments` 等插件在同一 D1 批次内挂载关联数据。
3. **Feed 与 Sitemap 接入**：`plugins/entries/src/server/feeds.ts` 与 `sitemap.ts` 通过根目录 `worker-hooks.ts` 的 `metaExtraRoutes` 挂载至站点根路径（`/rss.xml`、`/atom.xml`、`/feed.json`、`/sitemap.xml` 及带语言前缀变体）。

```text
plugins/entries/
├── rin.plugin.json
└── src/
    ├── server.ts                  # 服务端插件入口、Queue 消费者、ai 设置段、entry.published 通知
    ├── server/
    │   ├── routes-public.ts       # /v1/entries 公开列表与详情路由
    │   ├── entries.ts             # /v1/admin/entries 路由聚合、删除与 AI 摘要触发
    │   ├── entries-list.ts        # 后台列表与详情（entries:filter / entry:hydrate-batch-plan）
    │   ├── entries-create.ts      # POST 创建与 compile 任务构建
    │   ├── entries-update.ts      # PUT 更新与差异编译跳过
    │   ├── entries-bulk.ts        # /batch 批量发布/取消发布/置顶/删除
    │   ├── entries-batch.ts       # /translate-batch 批量翻译路由
    │   ├── entries-stale-renders.ts # /stale-renders 与单译文渲染回写
    │   ├── translation-compile.ts # entries:compile-translation Queue 处理器
    │   ├── ai.ts                  # /v1/admin/ai/translate 单次翻译接口
    │   ├── feeds.ts               # RSS 2.0 / Atom / JSON Feed 1.1（由 worker-hooks 挂载）
    │   ├── sitemap.ts             # 多语言 hreflang Sitemap（由 worker-hooks 挂载）
    │   ├── notification-events.ts # entry.published 四语言通知事件与默认模板
    │   └── mcp-tools.ts           # 5 个 MCP 工具定义
    ├── ai/
    │   ├── translate-entry.ts     # 整篇译文翻译与任务编排
    │   ├── translate-job.ts       # 批量翻译任务状态持久化
    │   └── translate-text.ts      # OpenAI / Workers AI 文本块翻译
    ├── migrations.ts              # 0001_init_entries.sql
    ├── ssr.tsx                    # 首页/归档/详情 SSR 页面、导航与 site:stats Live Fragment
    ├── admin.ts                   # 管理后台路由、菜单、设置段与可选 media 注入
    └── admin/                     # EntriesPage / EntryEditorPage / 批量翻译与设置组件
```

## 清单与能力声明

| 清单字段 | 值 |
| :--- | :--- |
| `id` | `entries` |
| `defaultEnabled` / `locked` | `true` / `true`（核心锁定插件，不可在后台禁用） |
| `ownedTables` | `["entries", "entry_translations"]` |
| 入口文件 | `server: ./src/server.ts`、`migrations: ./src/migrations.ts`、`ssr: ./src/ssr.tsx`、`admin: ./src/admin.ts`、`styles: ./src/styles.less`、`islands.EntryAdminActions: ./src/island-admin-actions.ts` |
| `serverCapabilities.routes` | `["/v1/entries", "/v1/admin/entries", "/v1/admin/ai"]` |
| `serverCapabilities.publicReadRoutes` | `["/v1/entries"]` |
| `serverCapabilities.events` | `["admin:settings-sections", "entry:after-publish", "user:before-delete"]` |
| `serverCapabilities.services` | `["queue", "mcp", "notifier"]` |
| 服务端 DI `inject` | 必需：`["router"]`；可选：`["queue", "mcp", "markdown", "notifier"]` |
| SSR DI `inject` | 必需：`["ssr"]` |
| Admin DI `inject` | 必需：`["admin"]`；可选：`["media"]` |

**Queue 任务与通知事件**：
- **Queue 任务**：`entries:compile-translation`（编译并清洗单条译文）、`ai-translate-entry`（单篇目标语言 AI 翻译，非最终重试失败时抛出异常触发 Queue 重试）。
- **通知事件**：`entry.published`（内置 `zh-CN` / `zh-TW` / `en` / `ja` 四语言默认模板，变量：`siteName`、`title`、`entrySlug`、`entryType`、`url`、`timestamp`），由 `entry:after-publish` 自动触发并传入真实文章标题。
- **用户删除保护**：监听 `user:before-delete`，若目标用户仍拥有文章则返回 `{ blocked: true, messageKey: "users.cannotDeleteOwner" }`，防止违反外键约束。
- **后台设置段**：注册 `id: "ai"` 设置段（存储键 `ai.config`，`apiKey` 自动脱敏，并暴露 `workersAiBound` / `workersAiBindingName`）。

## HTTP API 与 MCP 工具

### HTTP API

| 方法 | 路径 | 权限 / 鉴权 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/entries` | 公开 | 分页查询已发布列表；支持 `type`（`post`/`page`）、`tag`、`locale`、`limit`（默认 20，最大 50）、`offset` |
| `GET` | `/api/v1/entries/:slug` | 公开 | 按 `slug` 查询已发布文章或页面详情；支持 `locale` |
| `GET` | `/rss.xml`、`/:locale/rss.xml` | 公开 | RSS 2.0 订阅源（最多 30 篇，由 `worker-hooks.ts` 挂载） |
| `GET` | `/atom.xml`、`/:locale/atom.xml` | 公开 | Atom 订阅源 |
| `GET` | `/feed.json`、`/:locale/feed.json` | 公开 | JSON Feed 1.1 订阅源 |
| `GET` | `/sitemap.xml` | 公开 | 多语言 `xhtml:link` Sitemap（文章上限 500、页面上限 200） |
| `GET` | `/api/v1/admin/entries` | `entries:manage:own` / `any` | 后台文章列表；支持 `type`、`status`、分页及插件 `entries:filter` 参数 |
| `GET` | `/api/v1/admin/entries/:id` | 作者本人或 `entries:manage:any` | 获取单篇详情及全部译文；传 `includeRenderedHtml=0` 可省略编译 HTML |
| `POST` | `/api/v1/admin/entries` | `entries:manage:own` | 创建文章/页面，空 `slug` 自动回落为数字 ID（冲突时为 `post-<id>`），异步入队编译 |
| `PUT` | `/api/v1/admin/entries/:id` | 作者本人或 `entries:manage:any` | 全量更新文章与译文；正文未变化的译文跳过重复编译 |
| `PATCH` | `/api/v1/admin/entries/:id` | 作者本人或 `entries:manage:any` | 快捷切换 `pinned` 或 `listed` 状态并推进缓存纪元 |
| `DELETE` | `/api/v1/admin/entries/:id` | 作者本人或 `entries:manage:any` | 删除文章，触发 `media:sync-references` 与 `entry:after-delete` |
| `POST` | `/api/v1/admin/entries/batch` | `entries:manage:own` / `any` | 批量执行 `publish`、`unpublish`、`pin`、`unpin`、`delete`，触发 `entry:after-batch` |
| `GET` | `/api/v1/admin/entries/stale-renders` | `entries:manage:own` / `any` | 查询处于 `edge-fallback` 或 `render_version < targetVersion` 的待升级译文 |
| `PATCH` | `/api/v1/admin/entries/:id/translations/:locale/render` | 作者本人或 `entries:manage:any` | 回写浏览器端完整渲染结果（经 `sanitizeRenderedHtml` 清洗并更新 `render_version`） |
| `POST` | `/api/v1/admin/entries/:id/ai-summary` | 作者本人或 `entries:manage:any` | 触发 AI 摘要：无覆盖正文时入队 `ai-summary`，否则通过 `ai-summary:generate` 同步生成 |
| `GET` | `/api/v1/admin/entries/translate-batch/status` | `entries:manage:own` / `any` | 读取批量 AI 翻译任务状态与 `queueBound` 标识 |
| `POST` | `/api/v1/admin/entries/translate-batch` | `entries:manage:own` / `any` | 启动批量翻译（有 Queue 时入队 `ai-translate-entry`，否则支持浏览器步进模式） |
| `POST` | `/api/v1/admin/entries/translate-batch/step` | `entries:manage:own` / `any` | 浏览器驱动模式下执行单条译文翻译 |
| `POST` | `/api/v1/admin/entries/translate-batch/cancel` | `entries:manage:own` / `any` | 取消当前批量翻译任务 |
| `POST` | `/api/v1/admin/ai/translate` | `admin` / `author` | 对 Markdown 正文或文本块执行实时 AI 翻译 |

### MCP 工具

| 工具名称 | 变更操作 | 所需权限 | 说明 |
| :--- | :---: | :--- | :--- |
| `list_entries` | 否 | `entries:manage:own` / `any` | 按 `type`、`status` 分页列出文章或页面（最大 `limit: 100`） |
| `get_entry` | 否 | `entries:manage:own` / `any` | 按 ID 获取详情；默认省略 `renderedHtml`/`toc`，可按 `locale`、`includeRenderedHtml`、`includeToc` 按需返回 |
| `create_entry` | 是 | `entries:manage:own` / `any` | 创建文章或页面，支持完整 `translations` 数组或简写 `title` + `contentMd` |
| `update_entry` | 是 | `entries:manage:own` / `any` | 先拉取当前文章再合并字段更新，支持更新单语言或全量 `translations` |
| `delete_entry` | 是 | `entries:manage:own` / `any` | 按数字 ID 删除文章或页面 |

## 数据库表与迁移

迁移文件：`src/migrations.ts`（`0001_init_entries.sql`）。

### `entries`

| 列名 | 类型与约束 | 说明 |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | 文章唯一 ID |
| `slug` | `TEXT NOT NULL`（唯一索引 `entries_slug_unique`） | URL 标识 |
| `type` | `TEXT DEFAULT 'post' NOT NULL` | 内容类型：`post` 或 `page` |
| `status` | `TEXT DEFAULT 'draft' NOT NULL` | 状态：`draft`、`published`、`archived` |
| `author_id` | `INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT` | 作者用户 ID |
| `cover_image` | `TEXT` | 封面图 URL |
| `pinned` / `listed` | `INTEGER DEFAULT 0` / `DEFAULT 1` | 是否置顶 / 是否出现在公开列表与 Feed |
| `published_at` / `created_at` / `updated_at` | `TEXT` | ISO-8601 UTC 时间戳 |

索引：`entries_slug_unique (slug)`、`entries_feed_idx (type, status, listed, pinned, published_at)`、`entries_author_idx (author_id)`。

### `entry_translations`

| 列名 | 类型与约束 | 说明 |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | 译文行 ID |
| `entry_id` | `INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE` | 所属文章 ID |
| `locale` | `TEXT NOT NULL` | 语言标签（与 `entry_id` 联合唯一） |
| `title` / `summary` / `ai_summary` | `TEXT` | 标题、手工摘要与 AI 摘要 |
| `content_md` / `rendered_html` / `plain_text` | `TEXT` | Markdown 原文、清洗后的 HTML 与纯文本 |
| `toc_json` / `features_json` | `TEXT` | 目录树 JSON 与特性标记（`hasCode`/`hasMath`/`hasMermaid`/`hasImages`） |
| `render_version` / `render_mode` | `INTEGER DEFAULT 1` / `TEXT DEFAULT 'edge-fallback'` | 渲染器版本与渲染模式（`browser-full` / `edge-fallback`） |
| `sort_order` / `updated_at` | `INTEGER DEFAULT 0` / `TEXT` | 译文排序权重与更新时间 |

索引：`entry_translations_entry_locale_unique (entry_id, locale)`、`entry_translations_locale_idx (locale)`、`entry_translations_render_state_idx (render_mode, render_version, entry_id)`、`entry_translations_render_version_idx (render_version, entry_id)`、`entry_translations_entry_order_idx (entry_id, sort_order, id)`。

## SSR 页面、插槽与管理后台扩展

### SSR 注册项（`src/ssr.tsx`）

- **导航项**：`/`（`order: 0`，匹配 `/page/:page` 高亮）与 `/archive`（`order: 10`）。
- **页面注册**：
  - `entries:home`（`priority: 10`，`mode: "home"`）：匹配 `/` 与 `/page/:page`，渲染 `theme.pages.Home`。
  - `entries:archive`（`priority: 10`，`mode: "archive"`）：匹配 `/archive`，拉取最多 500 篇文章按年份倒序分组，渲染 `theme.pages.Archive`。
  - `entries:detail`（`priority: -100`，`mode: "entry"`）：低优先级兜底匹配 `/post/:slug`（`post`）与 `/:slug`（`page`）；声明页面插槽 `["entry:meta", "entry:after-content"]`，并在 `prepare()` 中根据 `features` 自动注入隐藏节点 `data-rin-prose-enhance` 以按需启用代码高亮、KaTeX、Mermaid 与图片灯箱增强器。
- **Live Fragment**：注册 `site:stats`（`cacheable: true, maxAge: 30`），输出当前已发布且公开列出的文章总数 `<span class="rin-live-stats" data-count="...">`。

### 管理后台扩展（`src/admin.ts`）

- **路由**：`/entries`（统一文章列表，同时展示历史页面条目）、`/entries/new`（新建编辑器）、`/entries/:id`（编辑页，编辑历史 `type='page'` 条目时自动保留其原始类型与 `/:slug` 访问地址）。
- **侧边栏菜单**：`entries`（`section: "content", order: 10`）。顶部导航栏链接不再由独立页面自动生成，而是在「站点设置 → 导航菜单」中统一配置。
- **系统设置插槽**：向 `settings:sections` 注入 `entries-reading`（`order: 3`，阅读与展示）和 `entries-ai`（`order: 20`，AI 服务配置）。
- **对外暴露的编辑器插槽**：
  - `editor:actions`（位于 `EntryEditorPage.vue` 顶部工具栏，传入 `{ entryId, aiGenerating, onGenerateAiSummary }`）。
  - `editor:meta`（位于 `EntrySettingsDialog.vue` 文章设置弹窗内，传入 `{ tagsText, currentTranslation }`）。
- **可选依赖**：通过 `ctx.inject(["media"])` 接入 `media.ImagePickerDialog`，用于在编辑器中选择封面图与插图。

## 扩展点与代码示例

`entries` 触发的生命周期事件定义在 `@openrin/blog-core/events` 中：

| 事件名 | 调用模式 | 说明 |
| :--- | :--- | :--- |
| `entries:filter` | `serial` | 为 `GET /api/v1/admin/entries` 追加 SQL `WHERE` 条件与绑定参数 |
| `entry:write-batch` | `serial` | 在文章创建/更新的同一 `db.batch()` 中追加关联表写入语句 |
| `entry:hydrate-batch-plan` | `serial` | 在后台列表/详情查询的同一 `db.batch()` 中附带查询并回填自定义字段 |
| `public:entries-contributors` / `public:entry-contributors` | `waterfall` | 向公开 API 列表/详情的 `FastBatchContributor` 列表追加查询贡献者 |
| `entry:after-create` / `entry:after-update` / `entry:after-delete` | `parallel` | 单篇变更后的异步副作用钩子（如同步 FTS5 索引） |
| `entry:after-publish` | `parallel` | 首次发布或草稿转发布时触发（`ai-summary`、通知系统监听此事件） |
| `entry:after-batch` | `parallel` | 批量操作完成后触发，携带 `{ db, action, entryIds }` |

### 示例 1：在文章保存批次中写入扩展元数据

```ts
import "@openrin/blog-core/events";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";

export default defineServerPlugin({
  id: "reading-series",
  name: "Reading Series",
  inject: ["db"],
  apply(ctx) {
    const dbSvc = ctx.require("db");

    ctx.on("entry:write-batch", ({ entryId, body, statements, db }) => {
      const seriesSlug = typeof body.seriesSlug === "string" ? body.seriesSlug.trim() : "";
      if (!seriesSlug) return;
      const targetDb = db ?? dbSvc.raw;
      statements.push(
        targetDb
          .prepare("INSERT OR REPLACE INTO entry_series (entry_id, series_slug) VALUES (?, ?)")
          .bind(entryId, seriesSlug),
      );
    });

    ctx.on("entry:after-publish", async ({ entryId, slug }) => {
      console.log(`Published entry #${entryId}: /post/${slug}`);
    });
  },
});
```

### 示例 2：向文章详情页 SSR 插槽与后台编辑器插槽注入内容

```tsx
/** @jsxImportSource @openrin/jsx */
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";

export default defineSsrPlugin({
  id: "copyright-notice",
  inject: ["ssr"],
  apply(ctx) {
    const ssr = ctx.require("ssr");
    ctx.onDispose(
      ssr.addSlot("entry:after-content", ({ mode, model }) => {
        if (mode !== "entry") return null;
        const { entry } = model as { entry: { slug: string } };
        return <aside class="copyright-box">CC BY-NC-SA 4.0 · /post/{entry.slug}</aside>;
      }),
    );
  },
});
```
