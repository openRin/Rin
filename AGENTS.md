# AGENTS.md — Rin

Edge blogging platform: Cloudflare Workers + D1, Workers-native micro-frameworks (Sync Micro-JSX, Micro-Fetch Router, Micro-DB, Micro-Validator), Vue 3 Admin SPA, Vite 8.

## Commands

`bun run`: `dev` (Worker), `dev:admin`, `build` (syncs plugins + admin + web), `check`, `lint`, `lint:fix`, `test`, `db:migrate:local`, `deploy`.

## Acyclic DAG (strictly downward `@openrin/*`)

1. `contracts`, `i18n`, `markdown`, `db`, `ui`, `plugin-kernel` — `ui` and `plugin-kernel` are app-agnostic (no router/API/D1/business logic).
2. `edge-core` — Zero-business-logic Cloudflare empty-shell kernel (`drivers`, `static`, `live`, `resources`, `worker`); depends only on `contracts` and `plugin-kernel`.
3. `core`, `theme-sdk` — `theme-sdk` never imports `@openrin/db` or `cloudflare:workers`.
4. `theme-classic`, `server` — themes only import `theme-sdk`, `ui`, `i18n`, `contracts` (never D1/`cloudflare:workers`); `RinTheme` must export `Layout: (props: ThemeLayoutProps) => SsrNode`. `server` mounts foundation plugins (`auth`, `entries`, `media`) + 10 feature plugins on `@openrin/plugin-kernel` + `@openrin/edge-core`.
5. `apps/web`, `apps/admin` — `apps/admin` uses HTTP only (`@openrin/contracts`, `@openrin/plugin-kernel`, `@openrin/edge-core/resources`). `apps/web` runs `renderer-jsx` + 8 SSR plugins and `/_live/*` endpoints. All plugins share equal storage/Disable/Purge semantics.

## Rules

- **Files**: Target <300 lines/file. No `.mjs` (`.ts`/`.js` only).
- **Frameworks**: Vue 3 (`<script setup lang="ts">`, typed `defineProps`/`defineEmits`) in `@openrin/ui` (no `reka-ui`) & `apps/admin` (native `<textarea>` Markdown editor) only. `apps/web/src/islands/*` is zero-Vue vanilla TS. Never add React.
- **Styling**: Pure `.less` + `@openrin/ui/styles/tokens.less` vars. No Tailwind.
- **UI & Forms**: Use `@openrin/theme-sdk` (SSR) and `@openrin/ui` `Rin*` (Vue) layout/UI primitives instead of raw flex/grid `<div>`s, and `RinSelect`/`RinCheckbox`/`RinFileUpload` over native inputs.
- **Feedback & Modals**: Zero-CLS `toast` (`RinToaster`) over inline alerts; `RinDialog`/`RinPopover` over toggled inline form blocks.
- **Icons**: No hand-written `<svg>`. Use `lucide-vue-next` (`:size="N"`, not `width`/`height`) in Vue; `<Icon icon={...} />` (`@openrin/theme-sdk` + `lucide`) in SSR.
- **Routing**: Declarative via `apps/web/src/lib/router.ts`, `apps/web/src/ssr/page-registry.tsx`, and `app.lazy(...)` in `packages/server/src/index.ts`.
- **Types & Data**: `strict: true`, avoid `any`. Validate inputs with `@openrin/contracts` (`v`/`validateJson`); query D1 via `@openrin/db` helpers (`sql`, `findOne`, `findMany`, `insertRow`, `updateRow`, `deleteRow`).
- **Workers & Free Tier**: Only Worker + D1 (`DB`) required (never require KV/Images/R2/Queues; auto-detect R2 via `resolveR2Bucket`). Keep `apps/web/src/worker.ts` ultra-light for PoP cache hits. No Node-only APIs (`node:fs`, `node:child_process`, native addons) in Worker code (`packages/core`, `packages/server`, `packages/markdown/edge`, `apps/web/src`; `bun:sqlite` only in `__tests__`). Use `crypto.subtle`.
- **HTML Safety**: All stored/rendered user/editor HTML or SVG must pass `sanitizeRenderedHtml` (`@openrin/markdown/edge`).
- **Commits**: Conventional (`feat:`, `fix:`, `chore:`, `docs:`, `refactor:`, `test:`).
