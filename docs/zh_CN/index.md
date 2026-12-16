# Rin 文档

欢迎阅读 Rin 文档。所有文档均使用标准 GitHub-Flavored Markdown 编写，既可在 GitHub 上直接阅读，也可由文档站点统一构建渲染。

## 文档目录

- [快速开始](./guide/quick-start.md) — 一键部署到 Cloudflare Workers + D1，或几分钟内启动本地开发环境
- [部署指南](./guide/deploy.md) — Cloudflare Workers + D1 部署、GitHub Actions 自动部署、免重建动态绑定、S3 存储、Turnstile 防刷与从 Rin v0（`main`）迁移
- [社区插件与主题（`RIN_PLUGINS`）](./guide/plugins.md) — 通过管理后台 GitHub App 或 `RIN_PLUGINS` 安装与管理插件
- [插件开发](./plugins/overview.md) — 完整插件与主题开发文档系列：
  - [插件架构与清单（`rin-plugin.json`）](./plugins/overview.md)
  - [主题开发指南](./plugins/theme-development.md)
  - [功能模块与服务端开发](./plugins/module-development.md)
  - [管理后台扩展（`entries.admin` & 声明式资源）](./plugins/admin-extensions.md)
  - [本地调试、测试与发布](./plugins/testing-and-publishing.md)
- [API 令牌与 MCP 服务](./guide/api-and-mcp.md) — 使用个人访问令牌调用 REST API，以及通过内置 Streamable HTTP MCP 端点（`/api/mcp`）接入 AI 客户端
- [R2 写穿透镜像](./r2-mirror.md) — 0 Worker 读请求架构的优势、工作原理与双桶安全隔离
- [架构说明](./architecture.md) — 工作区边界、Worker 请求流、D1 读写分离、动态 Cloudflare 绑定、媒体缩略图、渲染引擎版本管理与插件构建管线

## 项目链接

- [README (简体中文)](../../README_zh_CN.md)
- [README (English)](../../README.md)
- [贡献指南 (简体中文)](../../CONTRIBUTING_zh_CN.md)
- [Contributing (English)](../../CONTRIBUTING.md)
- [工程规范 (`AGENTS.md`)](../../AGENTS.md)
