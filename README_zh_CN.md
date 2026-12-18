# Rin

[English](./README.md) | 简体中文

[![CI](https://github.com/openRin/Rin/actions/workflows/ci.yml/badge.svg)](https://github.com/openRin/Rin/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Deploy Guide](https://img.shields.io/badge/Deploy%20to-Cloudflare-F38020?logo=cloudflare&logoColor=white)](./docs/zh_CN/guide/deploy.md)

面向 Edge 架构的开源模块化博客平台，基于 **Sync Micro-JSX**、**Micro-Fetch Router**、**Typed Micro-DB**（纯 D1 SQL）、**Micro-Validator**、**Vue 3**（仅管理后台 SPA）、**零 Vue 原生 TS Islands**、**Vite 8**、**Pure Less** 与 **Cloudflare Workers + D1** 构建。

---

## 快速开始

```bash
bun install
bun run db:migrate:local
bun run dev
```

打开 `http://localhost:4321` 预览公开站点。本地调试管理后台时，可先执行 `bun run build:admin && bun run assemble:embedded-admin` 后访问 `http://localhost:4321/admin/setup`，或配合 `bun run dev:admin` 联调。

## 部署到 Cloudflare（免费版可用）

仅需 **Cloudflare Workers** + **D1**，无需预先配置任何环境变量：

- **Fork + GitHub Actions（推荐）**：先用最小权限 `CLOUDFLARE_API_TOKEN` 与 `CLOUDFLARE_ACCOUNT_ID` 零变量上线，绑定域名后只需追加 **`SITE_DOMAIN`**（如 `blog.example.com`）即可升级为 0-Worker `SITE_BUCKET` **R2 写穿透镜像**。
- **Workers 连接 GitHub**：Fork 后在 Cloudflare Dashboard 导入 `next` 分支（Build `bun run build`，Deploy `bun run deploy`），绑定 `DB` 即可上线，按需再绑定 `SITE_BUCKET` + `SITE_DOMAIN` 开启 R2 镜像。
- **开发者本地 CLI**：`bun install && bun run deploy`（开启 R2 镜像：`SITE_DOMAIN=blog.example.com bun run deploy`）。

查看 [快速开始](./docs/zh_CN/guide/quick-start.md) 与 [部署指南](./docs/zh_CN/guide/deploy.md) 了解完整部署步骤、免重建动态 Cloudflare 绑定、S3 存储、Turnstile 验证与从主分支（`main`）迁移指南。

---

## 核心特性

- **极致边缘性能** — Asset-First 静态资源直出（CSS/JS/字体/Admin SPA 消耗 0 次 Worker 请求），Workers 原生 Sync Micro-JSX SSR 结合 Cloudflare PoP 缓存（`caches.default`）与可选 KV 二级缓存（`CACHE_KV`）统一加速 HTML、Feed 与 `/sitemap.xml`（规范化查询参数 + O(1) `cache_epoch` 失效）、可见性门控且会话去重的访问统计信标、**D1 Sessions API 读写分离与副本路由**、`Server-Timing` 分步耗时诊断、单次 RTT 批处理查询与零 Vue 原生 TS Islands；纯阅读页面零客户端 JS。
- **内置主题与社区外观** — 默认内置 **Rin Classic**（`@openrin/theme-classic`，支持列表/正文封面图开关），并可通过后台 **GitHub App 插件管理器** 或 `RIN_PLUGINS` 安装 **[Shiue](https://github.com/openRin/theme-shiue)** 等社区主题，在 Master-Detail 主题面板中统一配置。
- **富文本 Markdown 排版** — 支持 GitHub 风格 Callouts（`NOTE`、`TIP`、`IMPORTANT`、`WARNING`、`CAUTION`）、Shiki 与边缘代码高亮、KaTeX 公式与 Mermaid 图表渲染，Worker 端通过 `sanitizeRenderedHtml` 做严格白名单清洗。
- **模块化与社区插件生态** — 内置 **评论**（Shiue 风格紧凑弹窗 + 嵌套回复）、**FTS5 全文搜索**、**动态（Moments）**、**友链**、**PV/UV 统计**、**访问洞察（Analytics Insights）**（多维堆叠柱状图与分层自动压缩）、**AI 摘要与一键批量翻译**（基于 Cloudflare Queue 异步执行）、**备份与导入**（Markdown / WordPress XML / 基于原生 `CompressionStream` 的 Rin `.zip` 完整备份包）均可独立开关；同时支持通过 `RIN_PLUGINS` 与 `@openrin/*` npm SDK 构建社区插件。
- **Cloudflare 免费版原生架构与双 R2 写穿透镜像** — 基于 Worker + D1 + **Cloudflare Queues**（`TASK_QUEUE`，`max_batch_size: 1`，严控 10ms CPU 与免费版每日 1 万次队列额度，彻底取消 `waitUntil`），原生 `HTMLRewriter` 清洗、`node:crypto` `scrypt` 密码哈希与 R2/S3 签名直传；自动识别 **R2**（`MEDIA_BUCKET`）、**Workers AI**、**KV**、**Images**、**Rate Limiter** 与 **Analytics Engine** 并在部署时自动保留 Dashboard 绑定（`scripts/cf-bindings.ts`）。可选 **双 R2 写穿透镜像模式**（`SITE_BUCKET` 与 `MEDIA_BUCKET` 严格隔离，Worker 仅挂 `/api/*`）可实现读流量 **0 Worker 请求**。
- **多语言与顺滑交互** — 原生支持 `zh-CN`、`zh-TW`、`en`、`ja`，缺少对应翻译时列表默认回退展示主语言版本；支持 Unicode 与自增数字 ID Slug、文章语言标签拖拽排序、个人资料与头像裁剪、全局无布局偏移 Toast 提示以及弹窗/浮层表单。

---

## 常用命令

| 命令 | 说明 |
| :--- | :--- |
| `bun run dev` | 启动 Web + API 本地开发服务器（`openrin dev`） |
| `bun run dev:admin` | 启动独立管理后台开发服务器（`openrin dev --admin`） |
| `bun run plugins:sync` | 拉取并生成 `RIN_PLUGINS` 指定的社区插件代码 |
| `bun run lint` | 运行 Biome 格式与代码规范检查 |
| `bun run check` | 检查全部工作区类型（`TypeScript 7` + `@vue/content-mapper`） |
| `bun run test` | 运行全部单元与集成测试 |
| `bun run build` | 同步插件、构建管理后台与 Web Worker 并组装 `/admin/` |
| `bun run deploy` | 构建并部署一体化 Worker、保留 Dashboard 绑定并自动应用 D1 迁移 |
| `bun run mirror:sync-assets` | 将 `.rin/dist/web/client` 静态资源同步上传至 `SITE_BUCKET` R2 镜像桶 |

---

## 文档导航

- [文档总览](./docs/zh_CN/index.md)
- [快速开始](./docs/zh_CN/guide/quick-start.md)
- [部署指南](./docs/zh_CN/guide/deploy.md)
- [API 令牌与 MCP 服务](./docs/zh_CN/guide/api-and-mcp.md)
- [社区插件与主题（`RIN_PLUGINS`）](./docs/zh_CN/guide/plugins.md)
- [R2 写穿透镜像](./docs/zh_CN/r2-mirror.md)
- [架构说明](./docs/zh_CN/architecture.md)
- [贡献指南](./CONTRIBUTING_zh_CN.md)
- [安全政策](./SECURITY.md)
- [开源协议 (MIT)](./LICENSE)
