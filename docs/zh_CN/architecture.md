# 架构说明

Rin 运行在 Cloudflare Workers 和 D1 上。底层内核仅处理 Cloudflare 平台原语，文章、评论、搜索、媒体、通知与主题全部以插件形式挂载在上面。面向用户的特性概览请参见 [核心特性](./features.md)。

## 分层架构（无环 DAG）

整个生态按严格向下的无环依赖图分成六层：

| 层级 | 包与目录 | 核心职责 |
| :---: | :--- | :--- |
| Layer 1 | `@openrin/contracts`、`jsx`、`i18n`、`markdown`、`db`、`ui`（Vue 3 / `./ssr` / `./dom`）、`plugin-kernel` | 校验、同步 Micro-JSX、多语言、Markdown 渲染与安全清洗、DB 辅助、UI 原语、插件生命周期与 DI |
| Layer 2 | `@openrin/edge-core` | 封装 D1 读写隔离与 KV 归属、存储、队列、缓存、声明式资源与 `<cf-live>` 实时片段（见 [边缘内核](./edge-kernel.md)） |
| Layer 3 | `@openrin/core`、`theme-sdk`、`admin-runtime`、`admin-ui`（SDK）；`@openrin/blog-core`（Rin） | 领域无关核心运行时与 SDK，以及博客专用 D1 快速读取器、FTS/标签辅助与表类型扩展 |
| Layer 4 | `@openrin/theme-classic`、`@openrin/server` | 默认经典主题与纯空壳 API 运行时（主题严禁直接依赖 D1 / `cloudflare:workers`） |
| Layer 5 | 7 个 SDK 平台插件 + 14 个内置博客插件 + 官方/社区独立插件 | 见下方清单；通过 `rin.plugin.json`（`manifestVersion: 2`）与 `RIN_PLUGINS` 在构建期静态合入 |
| Layer 6 | `@openrin/web-host`、`@openrin/admin-app` | 由 `rin.config.ts` 与 `@openrin/cli` 生成 `.rin/generated/*` 挂载：边缘 `fetch`/`scheduled`/`queue`/`email` 入口与 `/admin/` 动态 SPA |

- **7 个平台核心插件（`openRin/sdk`）**：`admin-console`、`auth`、`renderer-jsx`、`themes`、`notifications`、`modules`、`mcp`。
- **可选官方独立插件（按需通过 `RIN_PLUGINS` 安装）**：`openRin/plugin-oauth-oidc`、`openRin/plugin-turnstile`、`openRin/plugin-db-migrator` 等。
- **14 个内置博客插件（`openRin/Rin` `plugins/*`）**：`entries`、`media`、`tags`、`categories`、`revisions`、`comments`、`search`、`moments`、`friends`、`analytics`、`analytics-insights`、`ai-summary`、`importer`、`r2-mirror`（`entries` 拥有 `/v1/entries` 与博客 SSR 路由）。
- **5 个锁定核心插件**：`admin-console`、`auth`、`entries`、`renderer-jsx`、`modules`。

```mermaid
flowchart TB
    L1["Layer 1: 基础原语 (@openrin/contracts, jsx, i18n, markdown, db, ui, plugin-kernel)"]
    L2["Layer 2: 边缘内核 (@openrin/edge-core)"]
    L3["Layer 3: 核心与 SDK (@openrin/core, theme-sdk, admin-runtime, admin-ui, blog-core)"]
    L4["Layer 4: 主题与服务端空壳 (@openrin/theme-classic, @openrin/server)"]
    L5["Layer 5: 插件层 (7 SDK 平台插件 + 14 内置博客插件 + 社区/官方独立插件)"]
    L6["Layer 6: 运行时宿主 (@openrin/web-host, @openrin/admin-app)"]
    L1 --> L2 --> L3 --> L4 --> L5 --> L6
```

### 仓库与发包边界

| 仓库 | 定位 | 发布的 npm 包与频道 |
| :--- | :--- | :--- |
| [`openRin/sdk`](https://github.com/openRin/sdk) | 领域无关底座与 CLI | 25 个通用包（基础原语、边缘内核、核心/主题/后台运行时、空壳服务端、9 个平台插件、`web-host`、`admin-app`、`cli`），精确锁定版本引用 |
| [`openRin/Rin`](https://github.com/openRin/Rin) | 博客领域实现与聚合预设 | `@openrin/blog-core`、`@openrin/blog-admin`、`@openrin/theme-classic`、14 个博客插件包及 `@openrin/preset-blog`（2 个主 npm 频道：`release`/`latest`、`nightly`，`rc`/`alpha` 为单调同步的兼容别名；`dev` 仅 `main` 源码构建） |
| [`openRin/rin-template`](https://github.com/openRin/rin-template) | 唯一官方用户安装/部署仓库 | 仅依赖 `@openrin/preset-blog`，通过 `RIN_VERSION` 切换发布频道 |

社区主题（如 [Shiue](https://github.com/openRin/theme-shiue)）与官方独立插件（如 [`openRin/plugin-db-migrator`](https://github.com/openRin/plugin-db-migrator)）各自独立维护，构建时通过 `RIN_PLUGINS` 静态打包。

## 请求生命周期

1. 静态资源（`/assets/*`、`/fonts/*`）与管理后台静态文件（`/admin/*`）由 Cloudflare 免费的 Workers Static Assets（`ASSETS`）直接分发（`immutable`，0 Worker 请求、0 R2 重复写入）；SPA 回退路由经过 Worker 动态注入站点图标。
2. 公开页面（HTML、订阅源、`sitemap.xml`）优先命中边缘缓存或 [静态页面加速](./r2-mirror.md)（R2 + CDN 直出）。
3. 局部动态片段（如阅读计数）通过 `/_live/boot.js`、`/_live/batch` 和 `/_live/f` 按需加载，避免整页水合；不含交互组件的阅读页输出零模块 JS。
4. `/api/*`、`/api/mcp` 与后台操作路由至服务端插件；未命中缓存时才按需加载渲染器与当前主题进行 SSR。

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

## 数据库、队列与 Workers 原生能力

Rin 面向 Cloudflare 免费版设计，仅需绑定 **`DB`（D1）** 与 **`TASK_QUEUE`（Queue，`max_batch_size: 1`）**，生产代码中禁止 `waitUntil`，确保每次任务都在独立的 10ms CPU 预算内安全执行，且浏览器后台、CLI 与 MCP 客户端行为完全一致。

### `TASK_QUEUE` 异步任务类型

- Markdown 编译与原生 `HTMLRewriter` 安全清洗
- AI 摘要生成与多语言批量翻译
- 存量媒体链接批量重写（`media:rewrite-urls`）
- 静态页面缓存增量更新与分片全量重建（`mirror:render-batch` → `mirror:finalize`；全站级改动先写 `_rin_mirror_dirty.json` 等待手动一键刷新）
- 统一通知投递（Webhook / Resend / Cloudflare Email Sending）与边缘缓存失效

### Workers 原生 API 与处理器

- **安全与哈希**：`sanitizeRenderedHtml`（原生 `HTMLRewriter`）、密码哈希 `node:crypto` `scrypt`（`N=1024, r=8, p=1`）与 `timingSafeEqual`
- **压缩与存储**：`.zip` 备份流使用原生 `CompressionStream("deflate-raw")`，媒体上传支持 R2/S3 预签名直传（`presign` → `PUT` → `complete`）
- **入站邮件钩子**：Worker 导出 `email()` 处理器（`EmailService` + `API_EMAIL_PLUGIN_IDS` AOT 分发），供 `openRin/plugin-mailbox` 等插件接入 Cloudflare Email Routing
- **读写一致性**：开启 D1 只读副本后，读请求走就近节点，写操作自动附带短暂会话书签（`rin_d1_bm`）避免刚保存刷新读到旧数据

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

### 可选绑定自动探测与降级

| 可选绑定 | 启用能力 | 未绑定时行为 |
| :--- | :--- | :--- |
| `SITE_BUCKET`（R2） | 静态页面加速（CDN 直出预渲染 HTML） | 自动回退至 Worker + Cache API 边缘缓存 |
| `MEDIA_BUCKET`（R2） | 媒体托管与签名直传 | 可改用 S3 兼容存储 |
| `AI`（Workers AI） | 免费边缘 AI 摘要与翻译 | 可改用 OpenAI 兼容外部 API |
| `IMAGES`（Cloudflare Images） | 服务端图片缩放与友链头像压缩 | 友链头像自动回退至浏览器 Canvas 压缩 |
| `RATE_LIMITER` / `ANALYTICS_ENGINE` | 边缘限流与扩展分析指标 | 自动跳过或使用有界内存/D1 统计，不影响核心功能 |

## 相关文档

- [核心特性](./features.md)
- [边缘内核](./edge-kernel.md)
- [静态页面加速](./r2-mirror.md)
- [插件架构与清单](./plugins/overview.md)
