# AGENTS.md — Rin

Edge blogging platform: Cloudflare Workers + D1, Workers-native micro-frameworks (Sync Micro-JSX, Micro-Fetch Router, Micro-DB, Micro-Validator), Vue 3 Admin SPA, Vite 8.

## Commands

`bun run`: `dev` (Worker), `dev:admin`, `build` (syncs plugins + admin + web), `check`, `lint`, `lint:fix`, `test`, `db:migrate:local`, `deploy`.

## Acyclic DAG (strictly downward `@openrin/*`)

1. `contracts`, `i18n`, `markdown`, `db`, `ui`, `plugin-kernel` — `ui` and `plugin-kernel` are app-agnostic (no router/API/D1/business logic).
2. `edge-core` — Zero-business-logic Cloudflare empty-shell kernel (`drivers`, `static`, `live`, `resources`, `worker`); depends only on `contracts` and `plugin-kernel`.
3. `core`, `theme-sdk`, `admin-sdk` — `theme-sdk` never imports `@openrin/db` or `cloudflare:workers`; `admin-sdk` provides HTTP/SWR cache, `AdminPluginHost`, shared Admin primitives/composables, and `coreApi`.
4. `theme-classic`, `server` — themes only import `theme-sdk`, `ui`, `i18n`, `contracts` (never D1/`cloudflare:workers`); `RinTheme` must export `Layout: (props: ThemeLayoutProps) => SsrNode`. `server` is a pure empty-shell API/runtime kernel (`@openrin/plugin-kernel` + `@openrin/edge-core`) accepting `plugins` and `communityPlugins` without hardcoded built-in plugins.
5. `plugins/*` — 18 default built-in plugins (`admin-console`, `auth`, `entries`, `media`, `renderer-jsx`, `themes`, `tags`, `comments`, `search`, `moments`, `friends`, `analytics`, `analytics-insights`, `ai-summary`, `importer`, `notifications`, `modules`, `mcp`; 5 locked core plugins: `admin-console`, `auth`, `entries`, `renderer-jsx`, `modules`) plus opt-in official plugins (`db-migrator`, enabled explicitly via `RIN_PLUGINS="builtin:db-migrator"` or `RIN_BUILTIN_PLUGINS`) live in `plugins/*` with `rin-plugin.json` (`manifestVersion: 2`), sharing equal storage/Disable/Purge semantics and build-time selection via `scripts/fetch-plugins.ts`.
6. `apps/web`, `apps/admin` — 100% pure dynamic empty shells: `apps/admin` uses HTTP only (`@openrin/contracts`, `@openrin/plugin-kernel`, `@openrin/edge-core/resources`, `@openrin/admin-sdk`) and boots `BUNDLED_ADMIN_PLUGINS` (Dashboard, Settings, Login, Setup, Modules all live in plugins); `apps/web` boots `BUNDLED_SSR_PLUGINS`, `BUNDLED_SERVER_PLUGINS`, and `BUNDLED_ISLANDS`, exposing `fetch`, `scheduled`, `queue`, and `email` (`EmailService`) Worker handlers.

## Rules

- **Files**: Target <300 lines/file. No `.mjs` (`.ts`/`.js` only).
- **Frameworks**: Vue 3 (`<script setup lang="ts">`, typed `defineProps`/`defineEmits`) in `@openrin/ui` (no `reka-ui`) & `apps/admin` (native `<textarea>` Markdown editor) only. `apps/web/src/islands/*` is zero-Vue vanilla TS. Never add React.
- **Styling**: Pure `.less` + `@openrin/ui/styles/tokens.less` vars. No Tailwind.
- **UI & Forms**: Use `@openrin/theme-sdk` (SSR) and `@openrin/ui` `Rin*` (Vue) layout/UI primitives instead of raw flex/grid `<div>`s, and `RinSelect`/`RinCheckbox`/`RinFileUpload` over native inputs.
- **Feedback & Modals**: Zero-CLS `toast` (`RinToaster`) over inline alerts; `RinDialog`/`RinPopover` over toggled inline form blocks.
- **Icons**: No hand-written `<svg>`. Use `lucide-vue-next` (`:size="N"`, not `width`/`height`) in Vue; `<Icon icon={...} />` (`@openrin/theme-sdk` + `lucide`) in SSR.
- **Routing**: Declarative via `apps/web/src/lib/router.ts`, `apps/web/src/ssr/page-registry.tsx`, and `app.lazy(...)` in `packages/server/src/index.ts`.
- **Types & Data**: `strict: true`, avoid `any`. Validate inputs with `@openrin/contracts` (`v`/`validateJson`); query D1 via `@openrin/db` helpers (`sql`, `findOne`, `findMany`, `insertRow`, `updateRow`, `deleteRow`).
- **Workers & Free Tier**: Worker + D1 (`DB`) + Queue (`TASK_QUEUE`, `max_batch_size: 1`) are required (`waitUntil` is banned in production code; heavy tasks run asynchronously in Queue). Never require KV/Images/R2 (auto-detect R2 via `resolveR2Bucket`; support signed R2/S3 uploads). Keep `apps/web/src/worker.ts` ultra-light for PoP cache hits and R2 Write-Through Mirror. Use Workers-native APIs (`HTMLRewriter`, `CompressionStream("deflate-raw")`, `node:crypto` `scrypt`/`timingSafeEqual`, `node:buffer`); no Node-only `node:fs`/`node:child_process`/native addons in Worker code (`packages/core`, `packages/server`, `packages/markdown/edge`, `apps/web/src`; `bun:sqlite` only in `__tests__`). `scripts/deploy-cf.ts` defaults new D1 databases to `"apac"` (`D1_LOCATION` / `DB_LOCATION` override).
- **HTML Safety**: All stored/rendered user/editor HTML or SVG must pass `sanitizeRenderedHtml` (`@openrin/markdown/edge` via native `HTMLRewriter`).
- **Docs Sync (Mandatory)**: Whenever architecture, built-in/official plugins, Worker handlers/bindings, env vars, plugin SDK APIs, or user-facing features change, MUST update the bilingual docs in `docs/zh_CN/` and `docs/en_US/` (and `../docs/ssg.config.ts` if sidebar items change) in the same task without waiting to be asked. Every page's `# H1` MUST exactly match its sidebar title in `ssg.config.ts`. In user-facing guides (`guide/*`, especially `user-handbook.md`), outline headings (`##`/`###`) MUST stay short and human-readable—do NOT append plugin IDs, internal keys, URLs, or unnecessary English jargon unless strictly necessary.
- **Commits**: Conventional (`feat:`, `fix:`, `chore:`, `docs:`, `refactor:`, `test:`).
