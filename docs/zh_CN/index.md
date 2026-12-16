# Rin 文档

欢迎阅读 Rin 文档。所有页面都采用标准的 Markdown 编写，可以直接在 GitHub 上浏览，也可以在文档站中阅读。

## 文档目录

- [快速开始](./guide/quick-start.md)：部署到 Cloudflare Workers + D1，或者在本地启动开发环境。
- [部署指南](./guide/deploy.md)：GitHub Actions 部署、Cloudflare Git 集成、本地 CLI、媒体存储和 Rin v0 迁移。
- [社区插件与主题](./guide/plugins.md)：在管理后台或通过 `RIN_PLUGINS` 安装插件和主题。
- [插件开发](./plugins/overview.md)：开发 Rin 插件和主题的完整指南：
  - [插件架构与清单](./plugins/overview.md)
  - [主题开发指南](./plugins/theme-development.md)
  - [功能插件开发指南](./plugins/module-development.md)
  - [管理后台扩展](./plugins/admin-extensions.md)
  - [本地调试、测试与发布](./plugins/testing-and-publishing.md)
- [API 令牌与 MCP 服务](./guide/api-and-mcp.md)：创建访问令牌、调用 REST API，以及连接 AI 客户端。
- [R2 写穿透镜像](./r2-mirror.md)：通过 Cloudflare CDN 和 R2 分发静态页面，减少 Worker 请求。
- [架构说明](./architecture.md)：仓库结构、请求处理方式和可选的 Cloudflare 绑定。
- [边缘内核（@openrin/edge-core）](./edge-kernel.md)：Rin 底层运行时底座的说明和独立使用示例。

## 项目链接

- [README (简体中文)](../../README_zh_CN.md)
- [README (English)](../../README.md)
- [贡献指南 (简体中文)](../../CONTRIBUTING_zh_CN.md)
- [Contributing (English)](../../CONTRIBUTING.md)
- [工程规范 (`AGENTS.md`)](../../AGENTS.md)
