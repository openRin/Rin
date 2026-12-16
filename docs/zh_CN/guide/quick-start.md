# 快速开始

几分钟即可将 Rin 部署到 **Cloudflare Workers + D1 免费版**——无需自备服务器、无需任何必填环境变量，也不依赖付费绑定。

## 1. 部署到 Cloudflare

Rin 提供两种标准部署方式（详情与参数说明见 [部署指南](./deploy.md)）：

- **Cloudflare Workers 连接 GitHub 仓库（推荐 · 零 Secret）**：Fork [openRin/Rin](https://github.com/openRin/Rin)（包含 `next` 分支），在 Cloudflare Dashboard 导入仓库（Production branch 设为 `next`，Build command 设为 `bun run build`，Deploy command 保持默认 `npx wrangler deploy`），绑定名为 `DB` 的 D1 数据库后，访问 `https://<your-worker>.workers.dev/admin/setup` 即可自动建表并完成初始化。
- **Fork + GitHub Actions（进阶 · 支持后台插件商店）**：Fork 仓库并在 Actions Secrets 中填入 `CLOUDFLARE_API_TOKEN` 与 `CLOUDFLARE_ACCOUNT_ID`，运行 **Deploy to Cloudflare Workers**（`next` 分支），可全自动建库、迁移并配合 **后台 → 功能模块** 中的 GitHub App 一键安装社区主题与插件。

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

- **部署与动态绑定**：前往 [部署指南](./deploy.md) 了解如何免重建挂载 R2、Workers AI、KV、Queues、Images、Rate Limiter、Analytics Engine 或 S3，以及从 Rin v0 迁移。
- **主题与插件**：前往 [社区插件与主题指南](./plugins.md) 了解如何通过后台或 `RIN_PLUGINS` 安装 `openRin/theme-shiue` 等插件。
- **API 与 AI 客户端**：前往 [API 令牌与 MCP 服务](./api-and-mcp.md) 创建访问令牌（`rin_pat_*`）并通过 `/api/mcp` 接入 Claude Code / Cursor。
