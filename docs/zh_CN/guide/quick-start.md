# 快速开始

几分钟即可将 Rin 部署到 **Cloudflare Workers + D1 免费版**——无需自备服务器、无需任何必填环境变量，也不依赖付费绑定。

## 1. 一键部署到 Cloudflare

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/openRin/Rin/tree/next)

1. 点击上方 **Deploy to Cloudflare** 按钮，将 Rin 克隆到你的 GitHub/GitLab 仓库并自动创建 Worker 与 D1 数据库。
2. 首次部署完成后，访问 `https://<your-worker>.workers.dev/admin/setup` 初始化管理员账号与站点信息。

> 需要自定义 Worker/D1 名称、配置 GitHub Actions、绑定 R2/S3 存储或从 Rin v0（`main`）迁移？请查看完整的 [部署指南](./deploy.md)。

---

## 2. 本地开发

环境要求：[Bun](https://bun.sh/)（`>= 1.3`）。

```bash
git clone -b next https://github.com/openRin/Rin.git
cd Rin
bun install
bun run db:migrate:local
bun run dev
```

- **公开博客**：访问 `http://localhost:4321`
- **管理后台**：
  - **嵌入式模式**：先构建并组装一次后台资源（`bun run build:admin && bun run assemble:embedded-admin`），然后访问 `http://localhost:4321/admin/setup`。
  - **热更新模式**：在第二个终端并行运行 `bun run dev:admin`。

---

## 3. 接下来

- **部署与动态绑定**：前往 [部署指南](./deploy.md) 了解如何免重建挂载 R2、Workers AI、KV、Queues、Images、Rate Limiter、Analytics Engine 或 S3。
- **主题与插件**：前往 [社区插件与主题指南](./plugins.md) 了解如何通过后台或 `RIN_PLUGINS` 安装 `openRin/theme-shiue` 等插件。
- **API 与 AI 客户端**：前往 [API 令牌与 MCP 服务](./api-and-mcp.md) 创建访问令牌（`rin_pat_*`）并通过 `/api/mcp` 接入 Claude Code / Cursor。
