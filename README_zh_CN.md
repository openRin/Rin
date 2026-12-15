# Rin

[English](./README.md) | 简体中文

[![CI](https://github.com/openRin/Rin/actions/workflows/ci.yml/badge.svg)](https://github.com/openRin/Rin/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

面向 Edge 架构的开源模块化博客平台，基于 **Hono JSX**、**Vue 3**、**Hono**、**Drizzle ORM**、**Vite 8**、**Pure Less** 与 **Cloudflare Workers + D1** 构建。

---

## 快速开始

```bash
bun install
bun run db:migrate:local
bun run dev
```

打开 `http://localhost:4321` 预览公开站点。本地调试管理后台时，可先执行 `bun run build:admin && bun run assemble:embedded-admin` 后访问 `http://localhost:4321/admin/setup`，或配合 `bun run dev:admin` 联调。

## 一键部署到 Cloudflare（免费版可用）

仅需 **Cloudflare Workers** + **D1**，无需预先配置任何环境变量。

```bash
bun install
bun run deploy
```

查看 [部署指南](./docs/guide/deploy.md) 了解 GitHub Actions 自动部署、无需重新构建的动态 R2 绑定、S3 存储、Turnstile 验证与从主分支（`main`）迁移指南。

---

## 核心特性

- **极致边缘性能** — Workers 原生 Hono JSX SSR 结合 Cloudflare PoP 缓存（`caches.default`）、**D1 Sessions API 读写分离与副本路由**、`Server-Timing` 分步耗时诊断、单次 RTT 批处理查询与按需激活 Vue 3 Islands；纯阅读页面零客户端 JS。
- **双内置主题与社区外观** — 默认提供 **Rin Classic**（三轨居中导航栏、多种顶栏与卡片样式）与 **Shiue**（瀑布流极简排版），并支持通过 `RIN_PLUGINS` 在构建期引入社区主题。
- **所见即所得排版** — 后台写作时在浏览器完成 Shiki 高亮、KaTeX 公式与 Mermaid 图表预渲染，Worker 端通过 `sanitizeRenderedHtml` 做严格白名单清洗。
- **模块化与社区插件生态** — 内置 **评论**（Shiue 风格紧凑弹窗 + 嵌套回复）、**FTS5 全文搜索**、**动态（Moments）**、**友链**、**PV/UV 统计**、**AI 摘要与多语言翻译**、**备份与导入**（Markdown / WordPress XML / Rin `.zip` 完整备份包 `rin-export-v1`）均可独立开关；同时支持通过 `RIN_PLUGINS` 在构建期接入社区功能模块。
- **免重建动态 R2 与兼容 S3 存储** — 自动识别 Cloudflare Dashboard 中动态绑定的任意 R2 存储桶（推荐 `MEDIA_BUCKET`），兼容 S3 Path-Style、目录前缀、`/blob/*` 私有代理与 **Cloudflare Turnstile** 防刷。
- **多语言与顺滑交互** — 原生支持 `zh-CN`、`zh-TW`、`en`、`ja`，支持文章语言标签拖拽排序、个人资料与头像编辑、全局无布局偏移 Toast 提示以及弹窗/浮层表单。

---

## 常用命令

| 命令 | 说明 |
| :--- | :--- |
| `bun run dev` | 启动 Web + API 本地开发服务器（`apps/web`） |
| `bun run dev:admin` | 启动独立管理后台开发服务器（`apps/admin`） |
| `bun run plugins:sync` | 拉取并生成 `RIN_PLUGINS` 指定的社区插件代码 |
| `bun run lint` | 运行 Biome 格式与代码规范检查 |
| `bun run check` | 检查全部工作区类型（`TypeScript 7` + `@vue/content-mapper`） |
| `bun run test` | 运行全部单元与集成测试 |
| `bun run build` | 同步插件、构建管理后台与 Web Worker 并组装 `/admin/` |
| `bun run deploy` | 构建并部署一体化的 Worker，同时自动应用 D1 迁移 |

---

## 文档导航

- [文档总览](./docs/README.md)
- [架构说明](./docs/architecture.md)
- [部署指南](./docs/guide/deploy.md)
- [API 令牌与 MCP 服务](./docs/guide/api-and-mcp.md)
- [社区插件与主题（`RIN_PLUGINS`）](./docs/guide/plugins.md)
- [贡献指南](./CONTRIBUTING_zh_CN.md)
- [安全政策](./SECURITY.md)
- [开源协议 (MIT)](./LICENSE)
