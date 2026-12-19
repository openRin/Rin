# 为 Rin 做贡献

[English](./CONTRIBUTING.md) | 简体中文

欢迎提交 Issue 与 Pull Request！请在提交 PR 前保持改动聚焦，并通过所有本地检查。

---

## 本地开发环境

前置要求：[Bun](https://bun.sh/)（`>= 1.4`）与 Git。

```bash
bun install
bun run db:migrate:local
bun run dev
```

如需单独调试管理后台 SPA：

```bash
bun run dev:admin
```

---

## 目录结构

Rin 采用零 `apps/` 的动态运行时架构，由 `@openrin/cli` 在构建期生成至 `.rin/generated/*`：

- `rin.config.ts` — 声明式应用配置，组装平台插件（`@openrin/plugin-*`）、内置博客插件（`plugins/*`）与 `@openrin/theme-classic`
- `worker-hooks.ts` — 面向贡献者仓库的轻量入口，复用 `@openrin/preset-blog` 的 Worker 生命周期钩子并接入 `@openrin/web-host`（SSR、缓存作用域、按需加载 Feeds/Sitemap 与 R2 镜像队列/变更钩子）
- `@openrin/web-host` 与 `@openrin/admin-app` — 由 `openRin/sdk` 提供的外部化 Worker 宿主与 Vue 3 + Vite 8 管理后台 SPA 运行壳（内置于 `/admin/`）
- `packages/*` — 博客专属包：`blog-core`（D1 快速读取、FTS/标签工具、RBAC）、`blog-admin`（后台共享工具）、`theme-classic`（默认 SSR/Pure Less 主题）以及 `preset-blog`（供精简 `rin-template` 安装使用的一体化预设）
- `plugins/*` — 14 个内置博客插件（`entries`、`media`、`tags`、`categories`、`revisions`、`comments`、`search`、`moments`、`friends`、`analytics`、`analytics-insights`、`ai-summary`、`importer`、`r2-mirror`）
- `scripts/*` — 维护脚本，包括 SDK 链接（`ensure-sdk.ts`、`link-local-sdk.ts`）、博客包发布与校验（`publish-blog.ts`）、部署后钩子（`deploy-hooks.ts`）、演示媒体同步（`sync-demo-media.ts`）、基准测试（`bench/`）与压测套件（`stress/`、`stress-frontend/`）

详见 [架构说明](./docs/zh_CN/architecture.md)。

---

## 提交 PR 前检查

```bash
bun run lint
bun run check
bun run test
bun run build
```

请遵循 [Conventional Commits](https://www.conventionalcommits.org/) 规范（如 `feat:`、`fix:`、`docs:`、`refactor:`、`chore:`、`test:`）。UI 中请统一组合使用 `@openrin/ui` / `@openrin/theme-sdk` 基础组件（避免手写布局 `<div>`），使用 `RinSelect`、`RinCheckbox`、`RinDialog`、`RinPopover`、`RinFileUpload` 等自定义控件，一次性事件反馈统一使用全局 `toast`（避免造成布局偏移），样式统一使用 Pure Less（`.less`），不要引入 `.mjs` 源码文件。
