# 核心特性

Rin 是一个专为 Cloudflare Workers、D1 与 Queue 打造的边缘优先（Edge-First）模块化博客平台，兼顾零冷启动体验、免费版友好架构与极致的插件扩展能力。

## 1. 边缘极速体验

- **R2 写穿透镜像（Write-Through Mirror）**：启用 `SITE_BUCKET` 后，公开页面（文章、归档、RSS/Atom/JSON Feed 与 `/sitemap.xml`）会预先渲染为静态文件写入 R2 并由 Cloudflare CDN 直接分发，静态读取实现 **0 Worker 请求消耗**。详情参见 [R2 写穿透镜像](./r2-mirror.md)。
- **细粒度 R2 缓存策略（`r2.cache`）**：通过 `r2.cache` 设置（`R2CacheConfig`）分别控制 HTML（默认 `no-cache` 配合 `ETag` / `304` 协商缓存）、订阅源（默认 `public, max-age=300, s-maxage=600`）以及媒体与哈希静态资源（`public, max-age=31536000, immutable`）的缓存头。
- **零 JS 纯净阅读页与按需水合**：不含交互组件的阅读页不输出模块化脚本；仅当文章存在对应内容时，才由轻量增强器按需懒加载 Shiki 代码高亮（`prose-shiki.ts`）、KaTeX 数学公式（`prose-katex.ts`，仅保留 woff2 字体）或 Mermaid 图表（`prose-mermaid.ts`）。
- **`<cf-live>` 局部动态片段与零 Vue 岛屿**：阅读页中的阅读计数等局部动态区块通过 `/_live/boot.js`、`/_live/batch` 与 `/_live/f` 按需加载，客户端交互岛屿（`apps/web/src/islands/*`）采用纯原生 TypeScript 编写，避免整页水合。
- **单批次 D1 查询与只读副本**：SSR 阶段通过 `extendPageBatch` 将页面与插件所需数据合并为单批次 D1 查询，降低往返延迟；开启 D1 只读副本时，写操作自动附带短暂的会话书签 Cookie（`rin_d1_bm`），确保作者保存后立即刷新即可读取最新内容。

```mermaid
flowchart TD
    Req["访客请求 (GET)"] --> MirrorCheck{"是否启用 R2 镜像?"}
    MirrorCheck -->|是| CDN["Cloudflare CDN + SITE_BUCKET"]
    CDN -->|静态命中| StaticResp["直接返回静态 HTML / Feed (0 Worker 请求)"]
    MirrorCheck -->|否| Worker["apps/web Worker 入口"]
    Worker -->|静态资源 /assets/* /fonts/*| Assets["ASSETS 绑定 (immutable)"]
    Worker -->|公开页面| EdgeCache{"命中边缘 Cache API 且 Epoch 有效?"}
    EdgeCache -->|HIT| CacheResp["返回边缘缓存 (ETag / 304)"]
    EdgeCache -->|MISS / 带有 rin_d1_bm| D1Batch["D1 单批次查询 (extendPageBatch) + SSR 渲染"]
    D1Batch --> StoreCache["写入边缘缓存并返回"]
```

## 2. 极轻量与 100% 免费版原生

- **自研零膨胀微框架体系**：不引入臃肿第三方运行时，内置同步 Micro-JSX、Micro-Fetch Router（`@openrin/contracts/router`）、Micro-DB（`@openrin/db`）、Micro-Validator（`@openrin/contracts` `v` / `validateJson`）以及零外部运行时依赖的 `@openrin/ui` + 纯 `.less` 样式。
- **极小 Worker 产物体积**：构建后的 Worker gzip 体积约 **320 KiB**（远低于 CI 设定的 `< 2.5 MiB` 上限），冷启动开销极低。
- **Workers 原生标准 API**：HTML/SVG 安全清洗直接使用原生 `HTMLRewriter`（`@openrin/markdown/edge` 的 `sanitizeRenderedHtml`），`.zip` 备份归档使用原生 `CompressionStream("deflate-raw")`，密码哈希采用 `node:crypto` `scrypt` 与 `timingSafeEqual`，媒体上传支持 R2/S3 预签名直传（`presign` -> `PUT` -> `complete`）。
- **强制 `TASK_QUEUE` 异步架构（零 `waitUntil`）**：仅需绑定 D1（`DB`）与 Queue（`TASK_QUEUE`，`max_batch_size: 1`）。所有重计算任务（Markdown 编译、AI 摘要与翻译、分片镜像重建、Webhook 投递）均在独立 Queue 消费调用中执行，拥有独立的 10ms CPU 预算，且保证浏览器后台、CLI 与 MCP 客户端行为完全一致。
- **可选绑定自动探测**：在 Cloudflare Dashboard 额外绑定 `MEDIA_BUCKET`（R2）、`AI`（Workers AI）、`IMAGES`、`RATE_LIMITER` 或 `ANALYTICS_ENGINE` 后，运行时自动启用对应能力；未绑定时平滑降级，不影响核心功能。

```mermaid
flowchart LR
    Mut["写操作 (Admin / CLI / MCP)"] --> D1Write["写入 D1 并递增 cache.epoch"]
    D1Write --> Enqueue["投递任务至 TASK_QUEUE (max_batch_size: 1)"]
    Enqueue --> Consumer["Worker Queue 消费端 (独立 10ms CPU 预算)"]
    Consumer --> Compile["Markdown 编译 + HTMLRewriter 清洗"]
    Consumer --> MirrorTask["分片重建 R2 镜像 (mirror:render-batch -> mirror:finalize)"]
    Consumer --> AITask["AI 摘要 / 批量翻译 / Webhook 投递"]
    Consumer --> Invalidate["刷新边缘缓存 Epoch 与隔离态缓存"]
```

## 3. 彻底可插拔的空壳架构

- **纯空壳运行时**：`apps/web`、`apps/admin` 与 `@openrin/server` 均为不包含博客业务逻辑的纯空壳容器，仪表盘、登录、初始化、站点设置与模块管理等全部界面与功能均通过插件注入。
- **20 个默认内置插件 + 可选官方插件**：`admin-console`、`auth`、`turnstile`、`oauth-github`、`entries`、`media`、`renderer-jsx`、`themes`、`tags`、`comments`、`search`、`moments`、`friends`、`analytics`、`analytics-insights`、`ai-summary`、`importer`、`notifications`、`modules`、`mcp` 位于 `plugins/*` 工作区；另提供按需启用的官方插件 `db-migrator`（通过 `RIN_PLUGINS="builtin:db-migrator"` 显式启用），以及 `monitors`、`incidents`、`status-page`、`theme-status` 与 `openrin/theme-shiue`、`openrin/plugin-demo-mode`、`openrin/plugin-mailbox` 等扩展。
- **统一契约与隔离语义**：内置插件与社区插件/主题共享完全一致的 `rin-plugin.json`（`manifestVersion: 2`）清单规范、表归属登记与 KV 隔离机制，支持运行时随时 **禁用（Disable）** 或 **彻底清理（Purge）** 全部表、KV 与迁移记录。详见 [插件架构概览](./plugins/overview.md)。
- **构建期裁剪与 GitHub App 一键安装**：通过 `RIN_BUILTIN_PLUGINS`、`RIN_PLUGINS` 与 `RIN_FORCE_PLUGINS` 在构建期静态裁剪或合入社区扩展；后台支持通过 GitHub App 配置（`plugins.github_app`）触发一键安装与部署。

```mermaid
flowchart TB
    L1["Layer 1: 基础原语 (@openrin/contracts, i18n, markdown, db, ui, plugin-kernel)"]
    L2["Layer 2: 边缘内核 (@openrin/edge-core: drivers, static, live, resources, worker)"]
    L3["Layer 3: 共享核心与 SDK (@openrin/core, theme-sdk, admin-sdk)"]
    L4["Layer 4: 主题与空壳服务端 (@openrin/theme-classic, @openrin/server)"]
    L5["Layer 5: 插件工作区 (plugins/*: 20 个默认内置插件 + 可选官方插件 + 社区插件)"]
    L6["Layer 6: 空壳应用入口 (apps/web Worker, apps/admin Vue 3 SPA)"]
    L1 --> L2 --> L3 --> L4 --> L5 --> L6
```

## 4. 现代内容生态与 Agent 就绪

- **原生四语国际化（i18n）**：内置 `zh-CN`、`zh-TW`、`en`、`ja` 四种语言支持，支持多语言路由前缀、本地化订阅源与 AI 辅助翻译。
- **统一媒体选择器与交互式裁剪**：管理后台内置统一媒体库选择器与交互式裁剪组件，支持多规格图片变体与安全 SVG 清洗。
- **开放订阅与标准备份**：原生提供 RSS（`/rss.xml`）、Atom（`/atom.xml`）、JSON Feed（`/feed.json`）、`/sitemap.xml` 及基于原生压缩流的 `.zip` 全量导出/导入备份。
- **内置 Streamable HTTP MCP 与细粒度令牌**：通过 `/api/mcp` 提供标准 Model Context Protocol（Streamable HTTP / JSON-RPC 2.0）接口，插件可通过 `mcp.registerTool` / `mcp.registerApiTool` 暴露工具，并配合作用域受限的 API Token 安全对接外部 AI Agent 与 CLI 工具。

## 下一步阅读

- [架构说明](./architecture.md)：了解仓库分层与请求生命周期。
- [边缘内核（`@openrin/edge-core`）](./edge-kernel.md)：深入了解 D1 隔离、`<cf-live>` 与声明式后台资源。
- [R2 写穿透镜像](./r2-mirror.md)：配置静态镜像与双桶安全隔离。
- [插件架构概览](./plugins/overview.md)：编写自定义插件与主题。
