# 架构说明

Rin 运行在 Cloudflare Workers 和 D1 上。底层只负责和 Cloudflare 平台打交道，文章、评论、搜索、媒体和主题都以插件的形式挂在上面。

## 仓库结构

整个仓库按职责分成几层：

- 基础包：`@openrin/contracts`、`@openrin/i18n`、`@openrin/markdown`、`@openrin/db` 和 `@openrin/ui` 提供数据校验、多语言文案、Markdown 渲染与消毒、数据库辅助函数以及管理后台的基础 Vue 组件。
- 插件与边缘层：`@openrin/plugin-kernel` 管理插件生命周期和依赖注入，`@openrin/edge-core` 封装 Cloudflare 的数据库、存储、后台任务、页面缓存和实时片段能力。
- 博客功能与主题：`@openrin/core` 和 `@openrin/server` 提供博客共享核心与纯空壳 API 运行时；`@openrin/theme-sdk`、`@openrin/theme-classic` 和 `@openrin/admin-sdk` 分别负责前台主题渲染、默认主题以及管理后台 SDK。
- 内置插件工作区：`plugins/*` 存放全部 15 个内置插件（`auth`、`entries`、`media`、`renderer-jsx`、`themes`、`tags`、`comments`、`search`、`moments`、`friends`、`analytics`、`analytics-insights`、`ai-summary`、`importer`、`mcp`），构建时与社区插件一起通过 `RIN_BUILTIN_PLUGINS` 和 `RIN_PLUGINS` 同步打包。
- 应用入口：`apps/web` 是运行在边缘的纯空壳 Worker 入口；`apps/admin` 是托管在 `/admin/` 下的 Vue 3 空壳管理后台，在启动时挂载打包进来的后台插件。

社区主题（例如 [Shiue](https://github.com/openRin/theme-shiue)）和社区插件存放在各自独立的仓库中，构建时通过 `RIN_PLUGINS` 一起打包进项目。

## 请求处理方式

1. 静态资源（`/assets/*`、`/fonts/*`、`/admin/`）直接由 Cloudflare 静态资源服务返回，不消耗 Worker 请求。
2. 公开页面（文章 HTML、RSS/Atom/JSON 订阅和 `/sitemap.xml`）优先读取边缘缓存；内容更新时会自动让旧缓存失效。如果启用了 [R2 写穿透镜像](./r2-mirror.md)，公开页面会直接从 CDN 和 R2 返回。
3. 页面里的局部动态内容（比如阅读计数）通过 `/_live/boot.js`、`/_live/batch` 和 `/_live/f` 按需加载，不需要把整页变成客户端应用。
4. `/api/*` 和管理后台请求路由到服务端插件；当公开页面未命中缓存时，才会加载渲染器和当前主题生成 HTML。

纯阅读页面如果不包含交互组件，输出中不会带有任何模块化的前端脚本。

## 数据库、队列与可选绑定

Rin 基于 Cloudflare 免费版设计，只需绑定一个 D1 数据库（`DB`）与一个 Cloudflare Queue（`TASK_QUEUE`，`max_batch_size: 1`）。所有重计算任务——Markdown 编译与原生 `HTMLRewriter` 安全清洗、AI 摘要与批量翻译、R2 镜像分片重建、以及 Webhook 投递——全部通过 Queue 异步执行（彻底取消 `waitUntil`），确保每次调用都在 10ms CPU 预算内安全完成，并让浏览器后台、CLI 与 MCP 客户端拥有完全一致的体验。密码校验采用 Workers 原生 `node:crypto` `scrypt`，归档压缩使用原生 `CompressionStream("deflate-raw")`，媒体上传支持 R2/S3 签名直传（`presign` → `PUT` → `complete`）。

开启 D1 只读副本后，读请求会路由到就近节点，而写入操作会带上短暂的会话书签，确保编辑完立刻刷新就能看到最新内容。

如果你在 Cloudflare Dashboard 里额外绑定了 R2（`MEDIA_BUCKET`）、Workers AI（`AI`）、Images（`IMAGES`）、Rate Limiter 或 Analytics Engine，Rin 会在运行时自动识别并启用对应能力；没有绑定时会自动降级或跳过，不影响基础功能使用。
