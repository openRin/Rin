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

- `apps/web` — Cloudflare Worker entrypoint, Sync Micro-JSX SSR, Pure Less styles, and zero-Vue vanilla TS Islands
- `apps/admin` — Vue 3 + Vite 8 Admin SPA (embedded at `/admin/`)
- `packages/*` — Shared contracts (Micro-Validator & Micro-Fetch `Router`), i18n, Markdown sanitizer/renderer, Typed Micro-DB, UI kit, Core, Theme SDK, built-in `theme-classic`, and API server
- `scripts/*` — Build-time plugin fetcher (`fetch-plugins.ts`), asset assembler (`assemble-admin.ts`), Cloudflare binding preserver (`cf-bindings.ts`), deploy helper (`deploy-cf.ts`), and SDK publisher (`sdk.ts`)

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
