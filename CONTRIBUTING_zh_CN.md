# 为 Rin 做贡献

[English](./CONTRIBUTING.md) | 简体中文

欢迎提交 Issue 与 Pull Request！请在提交 PR 前保持改动聚焦，并通过所有本地检查。

---

## 本地开发环境

前置要求：[Bun](https://bun.sh/)（`>= 1.2`）与 Git。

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

- `apps/web` — Cloudflare Worker 入口、Astro SSR 与 Vue Islands
- `apps/admin` — Vue 3 + Vite 管理后台 SPA
- `packages/*` — 协议契约、多语言字典、Markdown 渲染与消毒、D1 Schema、UI 组件、核心逻辑、主题与 Hono API

详见 [架构说明](./docs/architecture.md)。

---

## 提交 PR 前检查

```bash
bun run lint
bun run check
bun run test
bun run build
```

请遵循 [Conventional Commits](https://www.conventionalcommits.org/) 规范（如 `feat:`、`fix:`、`docs:`、`refactor:`、`chore:`、`test:`）。UI 中请统一使用自定义组件（`RinSelect`、`RinCheckbox`），不要引入原生 `<select>`、复选框或 `.mjs` 源码文件。
