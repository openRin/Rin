# 架构说明

Rin 运行在 Cloudflare Workers 和 D1 上。底层只负责和 Cloudflare 平台打交道，文章、评论、搜索、媒体和主题都以插件的形式挂在上面。更多特性概览参见 [核心特性](./features.md)。

## 仓库结构

整个仓库按严格向下的无环依赖图（Acyclic DAG）分成六层：

- **第 1 层（基础包）**：`@openrin/contracts`、`@openrin/jsx`、`@openrin/i18n`、`@openrin/markdown`、`@openrin/db`、`@openrin/ui`（Vue 3 组件、`./ssr` 与 `./dom` 原语）和 `@openrin/plugin-kernel` 提供数据校验、同步 JSX、多语言文案、Markdown 渲染与消毒、数据库辅助函数、UI 原语以及插件生命周期与依赖注入。
- **第 2 层（边缘内核）**：`@openrin/edge-core` 封装 Cloudflare 的数据库、存储、后台任务、页面缓存、声明式资源和 `<cf-live>` 实时片段能力（详见 [边缘内核](./edge-kernel.md)）。
- **第 3 层（核心与 SDK）**：`@openrin/core`、`@openrin/theme-sdk`、`@openrin/admin-runtime` 与 `@openrin/admin-ui`（由 `openRin/sdk` 发布），以及本地 `@openrin/blog-core`（提供博客快速读取器、FTS/标签辅助与 `@openrin/db` 业务表类型扩展）。
- **第 4 层（主题与服务端空壳）**：`@openrin/theme-classic` 提供默认博客主题，`@openrin/server` 提供纯空壳 API 运行时。
- **第 5 层（插件层）**：9 个通用平台插件由 `openRin/sdk` 提供（`admin-console`、`auth`、`turnstile`、`oauth-github`、`renderer-jsx`、`themes`、`notifications`、`modules`、`mcp`），12 个内置博客插件位于 `plugins/*`（`entries`、`media`、`tags`、`comments`、`search`、`moments`、`friends`、`analytics`、`analytics-insights`、`ai-summary`、`importer`、`r2-mirror`；其中 `admin-console`、`auth`、`entries`、`renderer-jsx`、`modules` 为核心锁定插件，且博客的 `/v1/entries` 接口与首页/归档/文章页 SSR 均由 `entries` 插件自行注册），构建时与独立官方/社区插件（如 `openRin/plugin-db-migrator`）一起通过 `RIN_PROFILE`、`RIN_BUILTIN_PLUGINS` 和 `RIN_PLUGINS` 同步打包（详见 [插件架构与清单](./plugins/overview.md)）。
- **第 6 层（应用入口）**：由 `rin.config.ts` 与 `@openrin/cli` 驱动，生成 `.rin/generated/*` 并在边缘挂载 `@openrin/web-host`（导出 `fetch`、`scheduled`、`queue` 与 `email` 四个处理器，并通过 `worker-hooks.ts` 接入静态页面加速、订阅源与 Sitemap 钩子）以及 `@openrin/admin-app`（托管在 `/admin/` 下的 Vue 3 动态管理后台）。

社区主题（例如 [Shiue](https://github.com/openRin/theme-shiue)）和社区插件存放在各自独立的仓库中，构建时通过 `RIN_PLUGINS` 一起打包进项目。

> **独立 SDK 仓库（[`openRin/sdk`](https://github.com/openRin/sdk)）与博客预设发包**：全部 25 个通用包（基础包、边缘内核、核心/主题/后台运行时、服务端空壳、9 个平台通用插件、`@openrin/web-host`、`@openrin/admin-app` 与 `@openrin/cli`）均在独立仓库 `openRin/sdk` 统一维护与发包，应用仓库通过精确锁定的 npm 版本引入。同时 `openRin/Rin` 将全部 15 个博客领域包（`@openrin/blog-core`、`@openrin/blog-admin`、`@openrin/theme-classic` 与 12 个 `@openrin/plugin-*` 博客插件）以及一站式聚合预设 `@openrin/preset-blog` 发布到 npm 的 4 个频道（`release`/`latest`、`rc`、`alpha`、`nightly`；`dev` 仅通过 `main` 分支源码提供），供唯一官方用户模板仓库 [`openRin/rin-template`](https://github.com/openRin/rin-template) 以单个依赖和 `RIN_VERSION` 变量直接构建部署。

```mermaid
flowchart TB
    L1["Layer 1: 基础原语 (@openrin/contracts, jsx, i18n, markdown, db, ui, plugin-kernel)"]
    L2["Layer 2: 边缘内核 (@openrin/edge-core)"]
    L3["Layer 3: 核心与 SDK (@openrin/core, theme-sdk, admin-runtime, admin-ui, blog-core)"]
    L4["Layer 4: 主题与服务端空壳 (@openrin/theme-classic, @openrin/server)"]
    L5["Layer 5: 插件层 (9 SDK 平台插件 + 12 内置博客插件 + 社区/官方独立插件)"]
    L6["Layer 6: 运行时宿主 (@openrin/web-host, @openrin/admin-app)"]
    L1 --> L2 --> L3 --> L4 --> L5 --> L6
```

## 请求处理方式

1. 静态资源（`/assets/*`、`/fonts/*`）与管理后台静态文件（`/admin/*`）直接由 Cloudflare 免费的 Workers Static Assets（`ASSETS`）边缘直出（自带 `immutable` 缓存头，不消耗 Worker 请求，也不重复写入 R2）；管理后台 SPA 路由回退由 Worker 动态注入站点图标。
2. 公开页面（文章 HTML、RSS/Atom/JSON 订阅和 `/sitemap.xml`）优先读取边缘缓存；内容更新时会自动让旧缓存失效。如果启用了 [静态页面加速](./r2-mirror.md)（将公开页面预渲染为静态 HTML 存入 Cloudflare R2），公开页面会直接从 CDN 和 R2 返回，并在部署产生新的客户端资源哈希时自动触发后台刷新。
3. 页面里的局部动态内容（比如阅读计数）通过 `/_live/boot.js`、`/_live/batch` 和 `/_live/f` 按需加载，不需要把整页变成客户端应用。
4. `/api/*` 和管理后台请求路由到服务端插件；当公开页面未命中缓存时，才会加载渲染器和当前主题生成 HTML。

纯阅读页面如果不包含交互组件，输出中不会带有任何模块化的前端脚本。

```mermaid
flowchart TD
    Req["HTTP 请求"] --> Route{"Worker 路由分发"}
    Route -->|"/assets/* /fonts/* /admin/"| Assets["ASSETS 静态资源直出"]
    Route -->|"/api/mcp 或 /api/*"| Api["@openrin/server 插件路由"]
    Route -->|"/_live/*"| Live["@openrin/edge-core/live 局部片段"]
    Route -->|"公开页面 / Feed / Sitemap"| Mirror{"是否启用静态页面加速?"}
    Mirror -->|是| R2Static["CDN + SITE_BUCKET 静态返回 (0 Worker 请求)"]
    Mirror -->|否| EdgeCache{"命中 Cache API 且 Epoch 有效?"}
    EdgeCache -->|HIT| Cached["返回缓存响应 (ETag / 304)"]
    EdgeCache -->|MISS / rin_d1_bm| SSR["D1 批量查询 (extendPageBatch) + 主题 SSR 渲染"]
    SSR --> Store["写入 Cache API 并返回"]
```

## 数据库、队列与可选绑定

Rin 基于 Cloudflare 免费版设计，只需绑定一个 D1 数据库（`DB`）与一个 Cloudflare Queue（`TASK_QUEUE`，`max_batch_size: 1`）。所有重计算任务——Markdown 编译与原生 `HTMLRewriter` 安全清洗、AI 摘要与批量翻译、媒体存量 URL 重写（`media:rewrite-urls`）、静态页面缓存增量/分片重建、以及统一通知投递（Webhook / Resend / Cloudflare Email Sending）——全部通过 Queue 异步执行（彻底取消 `waitUntil`），确保每次调用都在 10ms CPU 预算内安全完成，并让浏览器后台、CLI 与 MCP 客户端拥有完全一致的体验。全站级改动（如切换主题、站点设置、模块启停）会写入脏标记并提示用户一键全量刷新，避免频繁重复重建。Worker 同时提供 `email()` 入站邮件路由钩子（`EmailService` + `API_EMAIL_PLUGIN_IDS` AOT 分发），支持如 `openrin/plugin-mailbox` 等社区插件接入 Cloudflare Email Routing。密码校验采用 Workers 原生 `node:crypto` `scrypt`，归档压缩使用原生 `CompressionStream("deflate-raw")`，媒体上传支持 R2/S3 签名直传（`presign` → `PUT` → `complete`）。

```mermaid
flowchart LR
    Action["内容变更 (Admin / CLI / MCP)"] --> DBWrite["写入 D1 并更新 cache.epoch"]
    DBWrite --> Queue["TASK_QUEUE (max_batch_size: 1)"]
    Queue --> WorkerQ["Queue 消费端 (独立 10ms CPU 预算)"]
    WorkerQ --> Md["Markdown 编译 + HTMLRewriter 清洗"]
    WorkerQ --> Mirror["静态缓存分片重建 (mirror:render-batch -> mirror:finalize)"]
    WorkerQ --> AsyncJobs["AI 摘要 / 翻译 / Webhook 投递"]
    WorkerQ --> Purge["失效边缘缓存 Epoch 与隔离态缓存"]
```

开启 D1 只读副本后，读请求会路由到就近节点，而写入操作会带上短暂的会话书签（`rin_d1_bm`），确保编辑完立刻刷新就能看到最新内容。

如果你在 Cloudflare Dashboard 里额外绑定了 R2（`MEDIA_BUCKET`）、Workers AI（`AI`）、Images（`IMAGES`）、Rate Limiter 或 Analytics Engine，Rin 会在运行时自动识别并启用对应能力；没有绑定时会自动降级或跳过，不影响基础功能使用。

## 相关文档

- [核心特性](./features.md)
- [边缘内核（`@openrin/edge-core`）](./edge-kernel.md)
- [静态页面加速](./r2-mirror.md)
- [插件架构概览](./plugins/overview.md)
