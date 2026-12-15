# Rin

[English](./README.md) | 简体中文

[![CI](https://github.com/openRin/Rin/actions/workflows/ci.yml/badge.svg)](https://github.com/openRin/Rin/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

面向 Edge 架构的开源模块化博客平台，基于 **Astro**、**Vue 3**、**Hono**、**Drizzle ORM** 与 **Cloudflare Workers + D1** 构建。

---

## 快速开始

```bash
bun install
bun run db:migrate:local
bun run dev
```

打开 `http://localhost:4321/admin/setup`，完成站点信息与管理员账号初始化。

## 一键部署到 Cloudflare（免费版可用）

仅需 **Cloudflare Workers** + **D1**，无需预先配置任何环境变量。

```bash
bun install
bun run deploy
```

查看 [部署指南](./docs/guide/deploy.md) 了解 GitHub Actions 自动部署、前后端分离部署以及 R2 / Queues / Cron 可选增强。

---

## 核心特性

- **极速边缘体验** — Astro SSR 结合 Cloudflare PoP 缓存（`caches.default`）、单次 D1 批处理查询与轻量 Vue 3 Islands；纯阅读页面零客户端 JS。
- **双内置主题** — 默认提供 **Rin Classic**（经典悬浮导航与圆角卡片）与 **Shiue**（瀑布流极简排版），可在后台实时切换并调节参数。
- **所见即所得排版** — 后台写作时在浏览器完成 Shiki 高亮、KaTeX 公式与 Mermaid 图表预渲染，Worker 端仅做严格白名单清洗。
- **模块化功能** — **评论**、**全文搜索**、**动态（Moments）**、**友链**、**访问统计**、**AI 摘要与多语言翻译**、**内容导入**（Markdown / WordPress XML / Rin JSON）均可独立开关。
- **原生多语言** — 支持 `zh-CN`、`zh-TW`、`en`、`ja` 界面与内容路由，自动生成 `hreflang`、RSS / Atom / JSON Feed 与 Sitemap。
- **灵活部署模式** — 默认单 Worker 一体化运行，也支持禁用内置后台并将 Admin SPA 独立部署。

---

## 常用命令

| 命令 | 说明 |
| :--- | :--- |
| `bun run dev` | 启动 Web + API 本地开发服务器 |
| `bun run dev:admin` | 启动独立管理后台开发服务器 |
| `bun run lint` | 运行 Biome 格式与代码规范检查 |
| `bun run check` | 检查全部工作区类型 |
| `bun run test` | 运行全部单元与集成测试 |
| `bun run build` | 构建管理后台与 Web Worker |
| `bun run build:admin:standalone` | 构建独立部署版 Admin SPA |

---

## 文档导航

- [架构说明](./docs/architecture.md)
- [部署指南](./docs/guide/deploy.md)
- [贡献指南](./CONTRIBUTING_zh_CN.md)
- [安全政策](./SECURITY.md)
- [开源协议 (MIT)](./LICENSE)
