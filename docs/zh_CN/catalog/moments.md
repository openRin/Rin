# 随笔动态

`moments` 是 Rin 的轻量级短内容动态流（Microblog）插件，支持 Markdown 渲染、多语言随记译文、图片附件展示、响应式图片变体加载，以及独立的管理后台发布与编辑工作流。

## 架构概览

1. **轻量单表与多语言 JSON 存储**：每条动态将默认 Markdown/HTML、图片附件列表（`media_json`）与多语言译文映射（`translations_json`）保存在同一张 `moments` 表中，单次查询即可完成时间线读取与语言本地化。
2. **安全渲染与按需前端增强**：服务端写入时统一对客户端传入的 HTML 执行 `sanitizeRenderedHtml`（无预渲染 HTML 时使用 `renderMarkdownEdgeFallback`），并对媒体 URL 白名单校验（仅允许 `/blob/` 与 `http(s)://`）；同时注册 Queue 任务 `moments:compile` 支持异步重编译。SSR 页面通过 `needsEnhancer()` 自动检测代码/公式/Mermaid/图片并按需挂载前端增强器。
3. **与媒体库、Sitemap 联动**：创建/更新/删除动态时通过 `media:sync-references`（`refKind: "moment"`）同步引用计数；SSR 加载时通过可选 `ssrMedia` 服务拉取图片变体；向 `sitemap:urls` 贡献 `/moments` 页面。

```text
plugins/moments/
├── rin.plugin.json
└── src/
    ├── server.ts                  # 服务端入口、sitemap:urls、moments:compile Queue 任务与 MCP 注册
    ├── server/
    │   ├── moments.ts             # /v1/moments 公开读取与鉴权写路由（含 /batch）
    │   ├── moments-helpers.ts     # HTML 编译/清洗、媒体 URL 校验、译文清洗与权限校验
    │   ├── fast-reader.ts         # fetchMomentsPageFast 批量读取与多语言本地化
    │   └── mcp-tools.ts           # 4 个 MCP 动态管理工具
    ├── migrations.ts              # 0001_init_moments.sql
    ├── ssr.tsx                    # /moments SSR 页面、导航项与 needsEnhancer 检测
    ├── admin.ts                   # /moments、/moments/new、/moments/:id 路由与侧边栏菜单
    └── admin/                     # MomentsPage、MomentEditorPage、use-moment-editor、api 与样式
```

## 清单与能力声明

| 清单字段 | 值 |
| :--- | :--- |
| `id` | `moments` |
| `defaultEnabled` / `locked` | `true` / `false` |
| `ownedTables` | `["moments"]` |
| 入口文件 | `server: ./src/server.ts`、`ssr: ./src/ssr.tsx`、`admin: ./src/admin.ts`、`migrations: ./src/migrations.ts`（无 `islands`） |
| `serverCapabilities.routes` | `["/v1/moments"]` |
| `serverCapabilities.publicReadRoutes` | `["/v1/moments"]` |
| `serverCapabilities.events` | `["sitemap:urls"]` |
| `serverCapabilities.services` | `["queue", "mcp"]` |
| 服务端 DI `inject` | 必需：`["router"]`；可选：`["queue", "mcp"]` |
| SSR DI `inject` | 必需：`["ssr"]`；可选：`["ssrMedia"]` |
| Admin DI `inject` | `["admin"]` |

**Queue 任务与缓存域**：
- **Queue 任务**：`moments:compile`（根据 `{ momentId }` 使用 `renderMarkdownEdgeFallback` 重新编译主正文和 `translations_json` 内所有译文，并推进缓存纪元）。
- **缓存域**：`/v1/moments` 路由组应用 `cacheScopeMiddleware("moments")`，变更操作自动返回 `cacheEpoch`。

## HTTP API 与 MCP 工具

### HTTP API

| 方法 | 路径 | 权限 / 鉴权 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/moments` | 公开 | 分页获取动态时间线；参数 `limit`（默认 20，最大 50）、`offset`、可选 `locale` |
| `GET` | `/api/v1/moments/:id` | 公开 | 获取单条动态详情（含作者信息、`media` 与 `translations`） |
| `POST` | `/api/v1/moments` | `moments:manage:own` / `any` | 发布新动态，清洗 HTML/媒体/译文并同步 `media:sync-references` |
| `POST` | `/api/v1/moments/batch` | `moments:manage:own` / `any` | 批量删除动态（非 `moments:manage:any` 仅可删本人动态） |
| `PATCH` | `/api/v1/moments/:id` | 作者本人或 `moments:manage:any` | 更新正文、媒体列表与多语言译文，并重新同步媒体引用 |
| `DELETE` | `/api/v1/moments/:id` | 作者本人或 `moments:manage:any` | 删除单条动态并清理对应 `media_references` |

### MCP 工具

| 工具名称 | 变更操作 | 所需权限 | 说明 |
| :--- | :---: | :--- | :--- |
| `list_moments` | 否 | 公开 | 分页列出动态（最大 `limit: 50`）；默认省略 `renderedHtml`/`translations`，可传 `locale`、`includeRenderedHtml`、`includeTranslations` |
| `create_moment` | 是 | `moments:manage:own` / `any` | 发布一条新动态（`contentMd`） |
| `update_moment` | 是 | `moments:manage:own` / `any` | 按 ID 更新动态正文 |
| `delete_moment` | 是 | `moments:manage:own` / `any` | 按 ID 删除动态 |

## 数据库表与迁移

迁移文件：`src/migrations.ts`（`0001_init_moments.sql`）。在后台 Purge 清理该插件时，宿主自动删除 `moments` 表。

### `moments`

| 列名 | 类型与约束 | 说明 |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | 动态 ID |
| `author_id` | `INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE` | 作者用户 ID |
| `content_md` / `rendered_html` | `TEXT NOT NULL` | 默认语言 Markdown 原文与清洗后 HTML |
| `media_json` | `TEXT DEFAULT '[]' NOT NULL` | 图片附件 URL 数组（JSON） |
| `translations_json` | `TEXT DEFAULT '{}' NOT NULL` | 按语言键组织的 `{ contentMd, renderedHtml }` 映射（JSON） |
| `created_at` / `updated_at` | `TEXT NOT NULL` | ISO-8601 UTC 时间戳 |

索引：`moments_created_at_idx (created_at)`。

## SSR 页面与管理后台扩展

- **SSR 导航项**：向主导航注册 `/moments`（`order: 20`，文案键 `nav.moments`）。
- **SSR 页面（`moments`）**：
  - 匹配 `/moments`，调用 `fetchMomentsPageFast(db, { limit: 50, offset: 0, preloadedSite, fetchVariants })` 读取最新 50 条动态；若 `ssrMedia` 可用则自动加载图片变体。
  - 实现 `needsEnhancer(data, site)`：若任意动态包含附件图片、`<img>`、`<pre>`、数学公式或 Mermaid 图表，即通知宿主加载前端增强脚本。
  - 优先调用 `theme.pages.Moments({ model: { site, moments, total }, slots, render })`，未实现时使用 `theme.Layout` 渲染回退时间线并附加 `data-rin-prose-enhance` 标记。
- **管理后台扩展（`src/admin.ts`）**：
  - 注册路由 `/moments`（列表页）、`/moments/new`（新建页，宽屏编辑器布局）与 `/moments/:id`（编辑页）。
  - 注册侧边栏菜单 `moments`（`section: "content", order: 20`）。

## 扩展点与代码示例

### 示例 1：通过 Queue 触发动态重新编译（例如 Markdown 插件更新后）

```ts
import { enqueueTask } from "@openrin/server/task-queue";

await enqueueTask(c.env, {
  type: "moments:compile",
  data: { momentId: 42 },
});
```

### 示例 2：在自定义主题中定制随笔动态时间线

```tsx
/** @jsxImportSource @openrin/jsx */
import { type RinTheme, raw } from "@openrin/theme-sdk";

export const theme: RinTheme = {
  // ...Layout 与其他页面
  pages: {
    Moments({ model, slots, render }) {
      const Layout = theme.Layout;
      return (
        <Layout site={model.site} render={render} headerActions={slots.headerActions} title="Moments">
          <div class="moments-timeline">
            {model.moments.map((m) => (
              <article key={m.id} class="moment-card">
                <header>{m.authorName} · {m.createdAt.slice(0, 10)}</header>
                <div>{raw(m.renderedHtml)}</div>
              </article>
            ))}
          </div>
        </Layout>
      );
    },
  },
};
```
