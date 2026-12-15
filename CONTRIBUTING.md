# Contribute to Rin

English | [简体中文](./CONTRIBUTING_zh_CN.md)

Contributions are welcome! Keep changes focused, clean, and passing CI before opening a pull request.

---

## Local Setup

Prerequisites: [Bun](https://bun.sh/) (`>= 1.2`) and Git.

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

- `apps/web` — Cloudflare Worker entrypoint, Astro SSR, and Vue Islands
- `apps/admin` — Vue 3 + Vite Admin SPA
- `packages/*` — Shared contracts, i18n, Markdown sanitizer/renderer, DB schema, UI kit, Core, Theme SDK, Themes (`theme-classic`, `theme-shiue`), and Hono API server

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

Use [Conventional Commits](https://www.conventionalcommits.org/) (e.g., `feat:`, `fix:`, `docs:`, `refactor:`, `chore:`, `test:`), keep native `<select>` and `<input type="checkbox">` out of UI code (use `RinSelect` / `RinCheckbox`), and avoid adding `.mjs` source files.
