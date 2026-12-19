# Contribute to Rin

English | [简体中文](./CONTRIBUTING_zh_CN.md)

Contributions are welcome! Keep changes focused, clean, and passing CI before opening a pull request.

---

## Local Setup

Prerequisites: [Bun](https://bun.sh/) (`>= 1.4`) and Git.

```bash
bun install
bun run db:migrate:local
bun run dev
```

For Admin development alongside the Worker dev server:

```bash
bun run dev:admin
```

---

## Project Layout

Rin uses a zero-`apps/` dynamic runtime architecture generated into `.rin/generated/*` by `@openrin/cli`:

- `rin.config.ts` — Declarative app config assembling platform plugins (`@openrin/plugin-*`), built-in blog plugins (`plugins/*`), and `@openrin/theme-classic`
- `worker-hooks.ts` — Thin contributor re-export of `@openrin/preset-blog` Worker lifecycle hooks wired into `@openrin/web-host` (SSR, cache scopes, lazy feeds/sitemap, and R2 Mirror queue/mutation hooks)
- `@openrin/web-host` & `@openrin/admin-app` — Externalized Worker host and Vue 3 + Vite 8 Admin SPA shells provided by `openRin/sdk` (embedded at `/admin/`)
- `packages/*` — Blog-specific packages: `blog-core` (D1 fast-readers, FTS/tag helpers, RBAC), `blog-admin` (shared Admin helpers), `theme-classic` (default SSR/Pure Less theme), and `preset-blog` (all-in-one preset for thin `rin-template` installs)
- `plugins/*` — 14 built-in blog plugins (`entries`, `media`, `tags`, `categories`, `revisions`, `comments`, `search`, `moments`, `friends`, `analytics`, `analytics-insights`, `ai-summary`, `importer`, `r2-mirror`)
- `scripts/*` — Maintainer scripts for SDK linking (`ensure-sdk.ts`, `link-local-sdk.ts`), blog package publishing/verification (`publish-blog.ts`), post-deploy hooks (`deploy-hooks.ts`), demo media sync (`sync-demo-media.ts`), benchmarks (`bench/`), and stress suites (`stress/`, `stress-frontend/`)

See [Architecture](./docs/en_US/architecture.md) for package boundaries.

---

## Before Opening a PR

Run all checks locally:

```bash
bun run lint
bun run check
bun run test
bun run build
```

Follow [Conventional Commits](https://www.conventionalcommits.org/) (e.g., `feat:`, `fix:`, `docs:`, `refactor:`, `chore:`, `test:`). Compose `@openrin/ui` and `@openrin/theme-sdk` primitives instead of raw layout `<div>`s, use `RinSelect`, `RinCheckbox`, `RinDialog`, `RinPopover`, `RinFileUpload`, and `toast` (`RinToaster`) for transient feedback (avoid layout-shifting inline alerts), use Pure Less (`.less`), and avoid `.mjs` source files.
