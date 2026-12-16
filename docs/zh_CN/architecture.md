# 架构说明

Rin 采用严格单向依赖（DAG）的 Monorepo 架构：UI 原语保持纯洁，主题绝不直接访问数据库，Edge Worker 外壳保持极简以实现毫秒级冷启动。

---

## 工作区结构

```text
packages/
  contracts      共享 DTO、路由表、功能/插件 Schema、Micro-Validator (`v`) 与 Micro-Fetch `Router`
  i18n           类型安全的 UI 字典（zh-CN、zh-TW、en、ja）与本地化路径工具
  markdown       浏览器与边缘 Markdown 渲染器（Callouts、Shiki、KaTeX、Mermaid）及边缘 HTML/SVG 消毒器
  db             基于纯 D1 SQL 的 Typed Micro-DB（`sql`、`findOne`、`findMany` 等）、插件存储与 SQL 迁移
  ui             Vue 3 UI 原语、Pure Less 设计变量、Toast、Dialog、Turnstile
  plugin-kernel  Workers 原生 Cordis 风格插件微内核（`Kernel`、`Fiber`、`Service`、`inject`、LIFO `Dispose`）
  edge-core      零业务空壳 Cloudflare 微内核（5 大驱动、Static Engine、双模 `<cf-live>`、`ResourceRuntime`）

  core           RBAC 权限规则、站点设置存储、D1 读会话、边缘批处理读取器、HyperLogLog 与 Webhook
  theme-sdk      Sync Micro-JSX SSR 运行时（`@openrin/theme-sdk/jsx-runtime`）、布局原语、ViewModel 与 `defineTheme`

  theme-classic  内置 Rin Classic 主题（三栏居中导航、列表/正文封面图开关、圆角卡片）
  server         基于 `@openrin/plugin-kernel` 与 `@openrin/edge-core` 挂载基础插件（`auth`、`entries`、`media`）与 10 个功能插件

apps/
  admin          Vue 3 + Vite 8 管理后台 SPA（内置托管于 `/admin/`）
  web            Cloudflare Worker 入口、Sync Micro-JSX SSR 引擎与零 Vue 原生 TS Islands

scripts/
  fetch-plugins.ts  构建期 GitHub/本地插件拉取与代码生成（`RIN_PLUGINS`）
  assemble-admin.ts 将构建后的管理后台组装至 `apps/web/dist/client/admin`
  cf-bindings.ts    在 Wrangler 部署时保留 Cloudflare Dashboard 手动添加的绑定
  deploy-cf.ts      一体化 Cloudflare Worker + D1 部署脚本
  sync-r2-mirror.ts 同步静态资源至 `SITE_BUCKET` 并自动下发 Free Plan Zone Transform/Cache Rules
  sdk.ts            构建、打包、校验并发布 `@openrin/*` npm SDK 包
```

*（如 [Shiue](https://github.com/openRin/theme-shiue) 等社区主题托管在独立仓库中，并在构建期通过 `RIN_PLUGINS` 集成。）*

---

## 请求流转

1. **Worker 极简外壳（`apps/web/src/worker.ts`）** 采用 **Asset-First** 静态资源直出（不使用 `run_worker_first: true`），并通过声明式路由（`apps/web/src/lib/router.ts`）按需懒加载动态模块：
   - `/assets/*`、`/fonts/*`、`/admin/` 与 `/admin/assets/*` 由 Cloudflare Workers Static Assets 直接免费返回（**0 Worker 请求**），配合 `_headers` 设置 `immutable`（哈希静态资源与字体）及 `no-cache, must-revalidate`（`/admin/` 入口 HTML）；缺失的管理后台 SPA 深链接自动回落至 Worker，且 `apps/admin/src/router/index.ts` 内置 chunk 加载异常自动恢复。
   - 未配置 `site.favicon` 时，SSR 输出内联 `<link rel="icon" href="data:," />` 以消除浏览器自动请求 `/favicon.ico`；直接请求 `/favicon.ico`、`/favicon.png` 与 `/apple-touch-icon.png` 时按 `site.favicon` 动态提供（未设置时返回 `404`）。
   - 公开 `GET`/`HEAD` 页面（匿名读者 `Cache-Control: public, max-age=60, stale-while-revalidate=600`；携带 `rin_d1_bm` 书签的作者会话为 `private, no-cache, must-revalidate`）与 RSS/Atom/JSON Feed、`/sitemap.xml` 共用统一边缘缓存（`caches.default`），通过 `normalizeCacheUrl` 规范化查询参数（剥离 `?utm_*`/`?fbclid=*`）、O(1) `cache_epoch` 失效，并对非 `GET`/`HEAD` 请求直接返回 `405`；同时支持 `/page/:num` 简洁分页路径与 `?page=N`。
   - `POST /api/v1/analytics/visit` 与 `GET /api/v1/analytics/stats/:entryId` 懒加载轻量级 `@openrin/server/analytics` 处理器，利用单次 RTT `DB.batch()` + `waitUntil` 原子更新统计。客户端访问信标（`apps/web/src/client/enhancer.ts` + `apps/web/src/lib/visit-beacon.ts`）仅在 `document.visibilityState === "visible"` 时触发，并在 `sessionStorage` 中做 10 分钟去重。
   - `/_live/boot.js`、`POST /_live/batch` 与 `GET /_live/f` 懒加载 `@openrin/edge-core/live`，为静态页提供双模 `<cf-live>` 片段刷新与 Island 按需水合。
   - `/api/v1/admin/resources/*` 由 `@openrin/edge-core/resources` 驱动，为声明式插件自动提供分页查询、筛选、CRUD 与批量动作；其余 `/api/*` 请求通过 `ServerPluginHost` 挂载 `auth`、`entries`、`media` 与全部 10 个功能插件；SSR 缓存未命中时按需加载 `renderer-jsx` 与当前启用主题。
   - 不包含交互 Islands 或正文增强的纯静态阅读页面输出 **0 个 `<script type="module">` 标签**。
2. **D1 Sessions API 与读写分离（`@openrin/core` + `@openrin/server`）**：
   - 读请求开启 D1 Session（`withSession("first-unconstrained")`），由 Cloudflare 自动路由至最近的 D1 只读副本。
   - 写请求捕获并通过 `rin_d1_bm` `HttpOnly` Cookie 与 `X-D1-Bookmark` 响应头传递书签，保证写后立即可读一致性。
   - `Server-Timing` 精确输出各阶段耗时（`d1`、`replica/primary`、区域、SQL 耗时、鉴权与处理器）。
3. **D1 Fast Reader（`@openrin/core/fast-reader`）** 将整页查询合并为单次 RTT 批处理；当请求语言缺失对应译文时，列表与详情自动回退到主语言（`sort_order = 0`）版本。
4. **缓存失效**：文章、评论、友链、模块、用户资料、媒体缩略图或主题配置发生变更时自动递增 `cache_epoch`。

---

## 动态 Cloudflare 绑定、媒体缩略图与 `/blob/*` 代理

- **自动探测绑定（`packages/server/src/cf-bindings.ts`）**：无需修改代码或重建，自动探测 Cloudflare Dashboard 中添加的 **R2**（`MEDIA_BUCKET` 或除镜像桶外的任意 R2 绑定）、**Workers AI**（`AI`）、**Queues**（`TASK_QUEUE`）、**Images**（`IMAGES`）、**Rate Limiter**（`RATE_LIMITER`）与 **Analytics Engine**（`ANALYTICS_ENGINE`）。
- **部署安全保留绑定（`scripts/cf-bindings.ts`）**：`deploy-cf.ts` 部署前会自动拉取线上 Worker 绑定列表，将 Dashboard 手动添加的绑定与 `DB`、`ASSETS` 合并保留。
- **S3 兼容存储**：支持 Virtual-Hosted 与 Path-Style URL（`s3ForcePathStyle`）、目录前缀（`s3Folder`）与自定义公开域名（`s3AccessHost`）。
- **响应式媒体缩略图（`media_variants`）**：为图片生成 `sm`（`320w`）、`md`（`768w`）、`lg`（`1440w`）WebP 派生缩略图并保留原图。SSR Fast Reader 与后台 Markdown 预览会自动重写正文图片、封面、动态图片与头像以优先加载派生图（`data-rin-original-src` 保留原图供 Lightbox 放大查看与失败回退）。
- **统一 `/blob/*` 代理与 R2 媒体安全元数据**：输出 R2 对象及私有 S3 对象（未配置 `s3AccessHost` 时），附带安全响应头（`X-Content-Type-Options: nosniff`、`Content-Security-Policy: default-src 'none'; sandbox`），支持对历史 `application/octet-stream` 光栅图片进行魔数 MIME 嗅探以便浏览器内联预览、`?w=` 尺寸向下级联回退（`lg -> md -> sm`），并对 SVG/HTML 等可执行类型强制 `Content-Disposition: attachment`。通过 `putStorageObject` 上传至 R2 媒体桶时同样写入 `buildSafeR2MediaHttpMetadata`（HTML/XML 降级为 `application/octet-stream` + `attachment`，SVG 强制 `attachment`，光栅图 `inline` + `immutable`）。
- **可选双 R2 写穿透静态镜像（`SITE_BUCKET` + Worker 仅挂 `/api/*`）**：在运行时（`resolveMirrorBucket`）、部署期（`assertDistinctMirrorBucket`）、媒体上传与后台存储配置（`s3AccessHost` 同源校验）四层与 `MEDIA_BUCKET` 严格隔离；增量写穿透引擎（`apps/web/src/lib/r2-mirror.ts`）在约 20ms 内同步受影响的 HTML/Feed/Sitemap，并通过 `_rin_mirror_manifest.json` 立即删除改名/撤稿/删除页面的 R2 对象（支持 `POST /api/v1/admin/mirror/sync` 手动全量同步及 `CF_ZONE_ID` + `CF_API_TOKEN` 自动精确 Purge）。

---

## 构建期社区插件（`RIN_PLUGINS`）

- 可直接在 **后台 → 功能模块** 通过内置 **GitHub App 插件管理器** 一键创建并安装 GitHub App、管理插件仓库并触发 `workflow_dispatch` 部署，或手动配置 `RIN_PLUGINS`。
- 执行 `bun run build`（或 `bun run plugins:sync`）时，`scripts/fetch-plugins.ts` 读取 `RIN_PLUGINS`，下载 GitHub 归档或读取本地路径，校验 `rin-plugin.json` 并生成 `apps/web/src/generated/plugins.ts` 与 `plugin-styles.json`。
- 未设置 `RIN_PLUGINS` 时生成空桩代码，零网络请求、零运行时体积负担。
- 社区主题自动注册进 `THEME_METADATA_LIST` 与 `loadActiveTheme()`；社区功能模块自动出现在 **后台 → 功能模块**，其 `createApiRoutes()` 挂载于 `/api/v1/plugins/<id>` 并受 `requireFeature` 保护。
- 独立插件仓库可直接依赖已发布的 `@openrin/*` npm 包（`@openrin/theme-sdk`、`@openrin/contracts`、`@openrin/i18n`、`@openrin/ui`）。

---

## 内容渲染、版本管理、鉴权与安全

- **预渲染与版本化缓存**：富文本 Markdown（GitHub Callouts、Shiki 与边缘代码高亮、KaTeX 公式、Mermaid SVG）编译后经 `sanitizeRenderedHtml` 严格清洗入库。每条译文记录 `RENDER_VERSION`，当后台渲染引擎升级后自动检测旧缓存并提示一键重渲染。
- **三级 RBAC 与个人资料**：支持 `admin`、`author`、`member` 三级角色，采用 PBKDF2-SHA256 密码哈希与 HMAC-SHA256 会话令牌 / 个人访问令牌（`rin_pat_...`），支持通过 `PATCH /api/v1/auth/profile` 修改昵称、邮箱、头像与密码。
- **AI 与访问洞察**：支持一键批量 AI 翻译（优先使用 Queue，未绑定时自动回退至 `waitUntil` 异步任务；未配置外部 AI Key 时自动回退 Workers AI）以及带分层自动压缩的 `analytics-insights` 多维访问洞察图表。
- **防刷保护**：开启 **Cloudflare Turnstile** 后自动保护公开评论（`POST /api/v1/comments`）与友链申请（`POST /api/v1/friends/apply`），已登录管理员自动跳过验证。
- **备份与导入（`rin-export-v1`）**：支持通过 `GET/POST /api/v1/admin/import/*` 导出完整 `.zip` 备份包并按需选择恢复文章、译文顺序、媒体、别名、动态、评论与友链。
