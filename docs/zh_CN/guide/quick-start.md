# 快速开始

Rin 可以直接运行在 Cloudflare Workers、D1 和 Queues 免费版上，不需要自备服务器，也不要求配置付费服务或额外环境变量。

## 部署到 Cloudflare

有三种常见方式，完整步骤见 [部署指南](./deploy.md)：

- Fork + GitHub Actions（推荐）：Fork [openRin/Rin](https://github.com/openRin/Rin)（记得包含 `next` 分支），填入 `CLOUDFLARE_API_TOKEN`（需包含 **Workers Scripts**、**D1** 与 **Queues** 编辑权限）和 `CLOUDFLARE_ACCOUNT_ID` 就能直接上线。如果你有自己的域名，后续再加一个 `SITE_DOMAIN` 变量就能开启 R2 镜像。
- Cloudflare Workers 连接 GitHub：在 Cloudflare Dashboard 导入仓库（分支选 `next`，构建命令填 `bun run build`，部署命令填 `bun run deploy`），绑定名为 `DB` 的 D1 数据库和名为 `TASK_QUEUE` 的 Queue 即可。
- 本地 CLI：运行 `bun x wrangler login` 后执行 `bun run deploy`。

## 本地开发

本地需要安装 [Bun](https://bun.sh/)（1.3 或更高版本）。

```bash
git clone -b next https://github.com/openRin/Rin.git
cd Rin
bun install
bun run db:migrate:local
bun run dev
```

启动后可以访问：

- 公开博客：`http://localhost:4321`
- 管理后台（嵌入式）：先执行一次 `bun run build:admin && bun run assemble:embedded-admin`，然后访问 `http://localhost:4321/admin/setup`。
- 管理后台（热更新）：在另一个终端运行 `bun run dev:admin`。

## 接下来

- 日常写作与后台功能全览：查看 [博主使用手册](./user-handbook.md)。
- 免费版优化、缓存调优与安全建议：查看 [运维与最佳实践](./best-practices.md)。
- 了解全部核心特性与模块能力：查看 [功能特性总览](../features.md)。
- 绑定域名并减少 Worker 请求：查看 [R2 写穿透镜像](../r2-mirror.md)。
- 了解可选绑定、媒体存储或从 Rin v0 迁移：查看 [部署指南](./deploy.md)。
- 安装主题或社区插件：查看 [社区插件与主题](./plugins.md) 与 [插件架构与清单](../plugins/overview.md)。
- 通过脚本或 AI 客户端管理内容：查看 [API 令牌与 MCP 服务](./api-and-mcp.md)。
