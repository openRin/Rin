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

- `apps/web` — Cloudflare Worker entrypoint, Hono JSX SSR, Pure Less styles, and Vue 3 Islands
- `apps/admin` — Vue 3 + Vite 8 Admin SPA (embedded at `/admin/`)
- `packages/*` — Shared contracts, i18n, Markdown sanitizer/renderer, DB schema, UI kit, Core, Theme SDK, Themes (`theme-classic`, `theme-shiue`), and Hono API server
- `scripts/*` — Build-time plugin fetcher (`fetch-plugins.ts`), asset assembler, and Cloudflare deploy scripts

See [Architecture](./docs/architecture.md) for package boundaries.

---

## Before Opening a PR

Run all checks locally:

```bash
bun run lint
bun run check
bun run test
bun run build
```

Follow [Conventional Commits](https://www.conventionalcommits.org/) (e.g., `feat:`, `fix:`, `docs:`, `refactor:`, `chore:`, `test:`). Compose `@rin/ui` and `@rin/theme-sdk` primitives instead of raw layout `<div>`s, use `RinSelect`, `RinCheckbox`, `RinDialog`, `RinPopover`, `RinFileUpload`, and `toast` (`RinToaster`) for transient feedback (avoid layout-shifting inline alerts), use Pure Less (`.less`), and avoid `.mjs` source files.
