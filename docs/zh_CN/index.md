# Rin 文档

欢迎阅读 Rin 文档。所有页面都采用标准的 Markdown 编写，可以直接在 GitHub 上浏览，也可以在文档站中阅读。

## 文档目录

- [核心特性](./features.md)：极速边缘缓存与静态页面加速、Cloudflare 免费额度原生微内核、全可插拔空壳架构与多语言生态。
- [快速开始](./guide/quick-start.md)：部署到 Cloudflare Workers + D1，或者在本地启动开发环境。
- [部署指南](./guide/deploy.md)：使用 `openRin/rin-template` 部署到 Cloudflare Workers、配置版本频道与媒体存储。
- [从 Rin v0.3.x 迁移](./guide/migration-v0.md)：从旧版 `legacy` 分支（`v0.3.2`）导出备份并平滑升级到 Rin v1。
- [用户手册](./guide/user-handbook.md)：覆盖全部内置与可选插件的日常写作、媒体裁剪、评论友链、通知、统计 AI、备份与智能助手使用说明。
- [运维最佳实践](./guide/best-practices.md)：免费额度优化、缓存与新鲜度策略、安全防刷清单与故障排查。
- [安装与管理插件](./guide/plugins.md)：在管理后台或通过 `RIN_PLUGINS` 安装插件和主题。
- [插件开发](./plugins/overview.md)：开发 Rin 插件和主题的完整指南：
  - [插件架构与清单](./plugins/overview.md)
  - [主题开发指南](./plugins/theme-development.md)
  - [功能模块与服务端](./plugins/module-development.md)
  - [管理后台扩展](./plugins/admin-extensions.md)
  - [插件开发实战示例](./plugins/examples.md)
  - [插件最佳实践与陷阱](./plugins/best-practices.md)
  - [调试、测试与发布](./plugins/testing-and-publishing.md)
- [API 与 MCP](./guide/api-and-mcp.md)：创建访问令牌、调用 REST API，以及连接 AI 客户端。
- [静态页面加速](./r2-mirror.md)：将公开页面预渲染为静态 HTML 存入 Cloudflare R2，通过 CDN 分发并减少 Worker 请求。
- [架构说明](./architecture.md)：仓库结构、请求处理方式和可选的 Cloudflare 绑定。
- [边缘内核](./edge-kernel.md)：Rin 底层运行时底座 `@openrin/edge-core` 的说明和独立使用示例。

## 项目链接

- [README (简体中文)](../../README_zh_CN.md)
- [README (English)](../../README.md)
- [贡献指南 (简体中文)](../../CONTRIBUTING_zh_CN.md)
- [Contributing (English)](../../CONTRIBUTING.md)
- [工程规范 (`AGENTS.md`)](../../AGENTS.md)
