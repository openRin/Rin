# 博客插件与主题目录

Rin 的博客业务能力全部以标准插件与主题包的形式实现，与社区插件共用同一套 `manifestVersion: 2` 清单规范、`@openrin/plugin-kernel` 依赖注入容器、AOT 能力分发和 D1 独立迁移机制。

- 平台级通用插件（`admin-console`、`auth`、`turnstile`、`oauth-github`、`renderer-jsx`、`themes`、`notifications`、`modules`、`mcp`）由 `openRin/sdk` 提供（`@openrin/plugin-*`）。
- 本目录涵盖位于 `openRin/Rin` 仓库 `plugins/*` 下的 **13 个内置博客插件**以及 `packages/theme-classic` 下的默认主题 **Rin Classic**；D1 跨区迁移工具 [`openRin/plugin-db-migrator`](https://github.com/openRin/plugin-db-migrator) 已作为独立官方插件仓库维护，可通过 `RIN_PLUGINS="openRin/plugin-db-migrator#main"` 按需安装。

> 如需了解清单格式、AOT 路由编译与插件生命周期，请先阅读 [插件架构与清单](../plugins/overview.md)。

## 目录总览

### 内容与检索（Content & Search）

| 插件 ID | 名称 | 默认启用 | 锁定 | 源码目录 | 说明 |
| :--- | :--- | :---: | :---: | :--- | :--- |
| `entries` | [文章与页面](./entries.md) | 是 | 是 | `plugins/entries` | 统一多语言文章管理（兼容历史独立页面路由）、Queue 异步 Markdown 编译、RSS/Atom/JSON Feed、Sitemap 与 AI 翻译 |
| `media` | [媒体库与对象存储](./media.md) | 是 | 否 | `plugins/media` | R2/S3 媒体上传与签名直传、多规格图片压缩变体、引用追踪、URL 批量重写与孤立文件清理 |
| `tags` | [标签系统](./tags.md) | 是 | 否 | `plugins/tags` | 文章标签关联写入、SSR 批量查询注入、标签云与 `/tags/:slug` 归档页 |
| `categories` | [文章分类](./categories.md) | 否 | 否 | `plugins/categories` | 可选多级树形文章分类、祖先面包屑与子分类文章聚合、后台树形管理与 `/categories/:slug` 归档页 |
| `moments` | [随笔动态](./moments.md) | 是 | 否 | `plugins/moments` | 轻量级短内容动态流、多语言随记、图片附件与独立后台编辑器 |
| `search` | [全文搜索](./search.md) | 是 | 否 | `plugins/search` | 基于 D1 FTS5（`unicode61`）与 LIKE 降级的多语言全文检索、客户端搜索 Island 与 `search` DI 服务 |

### 互动与社区（Interaction）

| 插件 ID | 名称 | 默认启用 | 锁定 | 源码目录 | 说明 |
| :--- | :--- | :---: | :---: | :--- | :--- |
| `comments` | [评论系统](./comments.md) | 是 | 否 | `plugins/comments` | 访客与注册用户嵌套评论、Turnstile 防护、后台审核、通知事件与零框架评论 Island |
| `friends` | [友情链接](./friends.md) | 是 | 否 | `plugins/friends` | 友链展示、公开申请与头像裁剪上传 Island、头像本地化、Cron 健康检查与 Declarative Resource 注册 |

### 运维、分析与 AI（Operations & AI）

| 插件 ID | 名称 | 默认启用 | 锁定 | 源码目录 | 说明 |
| :--- | :--- | :---: | :---: | :--- | :--- |
| `analytics` | [访问统计](./analytics.md) | 是 | 否 | `plugins/analytics` | 隐私优先的 PV 计数、HyperLogLog UV 估算与站点统计概览 |
| `analytics-insights` | [统计图表](./analytics-insights.md) | 是 | 否 | `plugins/analytics-insights` | 访问与评论时序堆叠图表及 Cron 自动分层压缩 |
| `ai-summary` | [AI 摘要](./ai-summary.md) | 否 | 否 | `plugins/ai-summary` | 基于 Workers AI 或 OpenAI 兼容接口的异步文章摘要生成 |
| `importer` | [内容导入](./importer.md) | 是 | 否 | `plugins/importer` | Markdown、WordPress XML 与 Rin JSON 归档数据的导入与导出 |
| `r2-mirror` | [静态页面加速](./r2-mirror.md) | 是 | 否 | `plugins/r2-mirror` | 将公开页面预渲染为静态 HTML 存入 Cloudflare R2，实现静态页面加速与缓存策略管理 |

### 主题（Themes）

| 主题 ID | 名称 | 默认启用 | 锁定 | 源码目录 | 说明 |
| :--- | :--- | :---: | :---: | :--- | :--- |
| `classic` | [Rin Classic 主题](./theme-classic.md) | 是 | 否 | `packages/theme-classic` | 默认内置主题：悬浮导航栏、柔和画布、无边框圆角卡片与完整页面模板 |

## 协作关系总览

```mermaid
flowchart TB
  subgraph Content["内容与媒体核心"]
    ENTRIES["entries (锁定)"]
    MEDIA["media"]
    TAGS["tags"]
    CATEGORIES["categories"]
    SEARCH["search"]
    MOMENTS["moments"]
  end

  subgraph Community["社区与互动"]
    COMMENTS["comments"]
    FRIENDS["friends"]
  end

  subgraph Ops["分析、AI 与运维"]
    ANALYTICS["analytics"]
    INSIGHTS["analytics-insights"]
    AISUM["ai-summary"]
    MIRROR["r2-mirror"]
  end

  TAGS -- "entry:write-batch / entry:hydrate-batch-plan / contributors" --> ENTRIES
  CATEGORIES -- "entry:write-batch / entry:hydrate-batch-plan / contributors" --> ENTRIES
  SEARCH -- "entry:after-* 同步 FTS5" --> ENTRIES
  AISUM -- "entry:after-publish / ai-summary:generate" --> ENTRIES
  MEDIA -- "media:sync-references / ssrMedia / admin media" --> ENTRIES
  MEDIA -- "media:sync-references / ssrMedia" --> MOMENTS
  MEDIA -- "media:store-image / media:sync-references / ssrMedia" --> FRIENDS
  MEDIA -- "media:sync-references" --> COMMENTS
  COMMENTS -- "entry:after-content 插槽 / analytics:overview-batch" --> ENTRIES
  COMMENTS -- "comment:after-create" --> INSIGHTS
  COMMENTS -- "analytics:overview-batch" --> ANALYTICS
  FRIENDS -- "analytics:overview-batch" --> ANALYTICS
```

## 源码目录约定

Rin 博客插件遵循按目标运行时拆分的目录结构，由 `@openrin/cli` 在构建期静态打包至不同产物：

```text
plugins/<id>/
├── rin.plugin.json        # manifestVersion: 2 清单与 serverCapabilities 声明
├── package.json
└── src/
    ├── server.ts          # 服务端插件入口（defineServerPlugin）
    ├── server/            # 路由模块、Fast Reader、MCP 工具、配置段与业务辅助
    ├── migrations.ts      # D1 SQL 迁移数组（PluginMigration[]）
    ├── ssr.tsx            # SSR 页面、导航、插槽、Live Fragment 与 Page Batch 扩展
    ├── ssr/               # 可选：SSR 视图组件目录
    ├── admin.ts           # Vue 3 管理后台入口（defineAdminPlugin）
    ├── admin/             # Vue 页面组件、设置段、API 客户端与组合式函数
    ├── island.ts          # 零 Vue 客户端交互岛入口（原生 DOM / @openrin/ui/dom）
    └── island/            # 可选：客户端交互辅助模块
```

## API 路由挂载约定

在 `rin.plugin.json` 的 `serverCapabilities.routes` 和 `router.lazy(...)` 中声明的路径均以 `/v1/...` 开头（例如 `/v1/entries`）；`@openrin/web-host` 对外统一将其挂载到 `/api` 前缀下，因此客户端实际请求的 HTTP 路径为 `/api/v1/...`。
