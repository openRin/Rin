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

- `apps/web` — Cloudflare Worker 入口、Sync Micro-JSX SSR、Pure Less 样式与零 Vue 原生 TS Islands
- `apps/admin` — Vue 3 + Vite 8 管理后台 SPA（内置于 `/admin/`）
- `packages/*` — 协议契约（Micro-Validator 与 Micro-Fetch `Router`）、多语言字典、Markdown 渲染与消毒、Typed Micro-DB、UI 组件库、核心逻辑、Theme SDK、内置主题（`theme-classic`）与服务端 API
- `scripts/*` — 构建期插件拉取（`fetch-plugins.ts`）、资源组装（`assemble-admin.ts`）、Cloudflare 绑定保留（`cf-bindings.ts`）、部署脚本（`deploy-cf.ts`）与 SDK 发布工具（`sdk.ts`）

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
