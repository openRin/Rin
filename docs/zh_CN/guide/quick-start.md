# 快速开始

Rin 可以直接运行在 Cloudflare Workers、D1 和 Queues 免费版上，不需要自备服务器，也不要求配置付费服务或额外环境变量。

## 部署到 Cloudflare

[`openRin/rin-template`](https://github.com/openRin/rin-template) 是 Rin 面向用户的**唯一官方安装与部署方式**，完整步骤见 [部署指南](./deploy.md)：

1. 打开 [`openRin/rin-template`](https://github.com/openRin/rin-template)，点击 **Use this template** 创建你自己的博客仓库。
2. 在新仓库的 **Actions → Secrets** 中填入 `CLOUDFLARE_API_TOKEN`（需包含 **Workers Scripts**、**D1**、**Queues** 编辑权限与 **Account Settings** 只读权限）和 `CLOUDFLARE_ACCOUNT_ID`。
3. 运行内置 GitHub Actions 部署工作流，部署完成后从工作流日志末尾或 Cloudflare Dashboard → **Workers & Pages** 复制实际分配的 `https://<worker>.<subdomain>.workers.dev` 地址，先访问 `https://<worker>.<subdomain>.workers.dev/api/v1/health` 验证 Worker 在线，随后打开 `https://<worker>.<subdomain>.workers.dev/admin/setup` 完成初始化。如果你有自己的域名，后续再加一个 `SITE_DOMAIN=blog.example.com` 变量即可开启 [静态页面加速](../r2-mirror.md)（将公开页面预渲染为静态 HTML 存入 Cloudflare R2，实现静态站级访问速度与近零数据库读取），并通过 `https://blog.example.com/api/v1/health`、`https://blog.example.com/admin/setup` 与 `https://blog.example.com/admin/` 访问你的站点与后台。

> [!TIP]
> 如果你正在从旧版 Rin v0（`legacy` 分支）升级，请直接阅读 [从 Rin v0.3.x 迁移](./migration-v0.md)。

## 贡献者本地开发

克隆并从源码构建 `openRin/Rin`（`main` 分支，纯源码 `dev`）仅面向参与核心框架与内置插件开发的贡献者。本地需要安装 [Bun](https://bun.sh/)（1.3 或更高版本）：

```bash
git clone https://github.com/openRin/Rin.git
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

- 完整部署步骤、发布频道与媒体存储：查看 [部署指南](./deploy.md)。
- 从旧版 Rin v0.3.x 升级迁移：查看 [从 Rin v0.3.x 迁移](./migration-v0.md)。
- 日常写作与后台功能全览：查看 [博主使用手册](./user-handbook.md)。
- 免费版优化、缓存调优与安全建议：查看 [运维与最佳实践](./best-practices.md)。
- 了解全部核心特性与模块能力：查看 [功能特性总览](../features.md)。
- 绑定域名并开启静态页面加速：查看 [静态页面加速](../r2-mirror.md)。
- 安装主题或社区插件：查看 [社区插件与主题](./plugins.md) 与 [插件架构与清单](../plugins/overview.md)。
- 通过脚本或 AI 客户端管理内容：查看 [API 令牌与 MCP 服务](./api-and-mcp.md)。
