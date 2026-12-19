# 快速开始

准备一个 GitHub 账号和一个免费的 Cloudflare 账号，最快约 **3 分钟** 即可免费上线你的 Rin 博客，无需自备服务器或付费绑定。

> [!TIP]
> 如果你正在从旧版 Rin v0.3.x（`legacy` 分支）升级，请直接查看 [从 Rin v0.3.x 迁移](./migration-v0.md)。

<details>
<summary>查看纯文字版 3 步部署流程</summary>

[`openRin/rin-template`](https://github.com/openRin/rin-template) 是 Rin 面向用户的**唯一官方安装与部署方式**，完整说明见 [部署指南](./deploy.md)：

1. 打开 [`openRin/rin-template`](https://github.com/openRin/rin-template)，点击 **Use this template** 创建你自己的博客仓库。
2. 在新仓库的 **Actions → Secrets** 中填入 `CLOUDFLARE_API_TOKEN`（需包含 **Workers Scripts**、**D1**、**Queues** 编辑权限与 **Account Settings** 只读权限）和 `CLOUDFLARE_ACCOUNT_ID`。
3. 运行内置 GitHub Actions 部署工作流；完成后从日志末尾或 Cloudflare Dashboard → **Workers & Pages** 复制实际分配的 `https://<worker>.<subdomain>.workers.dev` 地址，先访问 `/api/v1/health` 确认服务在线，再打开 `/admin/setup` 完成初始化。有自定义域名时，可在 **Actions → Variables** 追加 `SITE_DOMAIN=blog.example.com` 并重新部署以开启 [静态页面加速](../r2-mirror.md)。

</details>

<details>
<summary>贡献者本地开发</summary>

克隆并从源码构建 `openRin/Rin`（`main` 分支）仅面向参与核心框架与内置插件开发的贡献者。本地需要安装 [Bun](https://bun.sh/)（1.3 或更高版本）：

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

</details>

## 接下来

- 完整权限说明、发布频道与媒体存储：查看 [部署指南](./deploy.md)。
- 从旧版升级迁移：查看 [从 Rin v0.3.x 迁移](./migration-v0.md)。
- 日常写作与后台功能全览：查看 [用户手册](./user-handbook.md)。
- 免费版优化、缓存调优与安全建议：查看 [运维最佳实践](./best-practices.md)。
- 了解全部功能与对比优势：查看 [核心特性](../features.md)。
- 绑定域名并开启静态直出：查看 [静态页面加速](../r2-mirror.md)。
- 安装主题或扩展插件：查看 [安装与管理插件](./plugins.md) 与 [插件架构与清单](../plugins/overview.md)。
- 通过脚本或 AI 客户端管理内容：查看 [API 与 MCP](./api-and-mcp.md)。
