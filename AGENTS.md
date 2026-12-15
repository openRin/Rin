# AGENTS.md — Rin Engineering Guidelines

Rin is a modular, edge-first blogging platform built on zero-dependency Workers-native micro-frameworks (**Sync Micro-JSX**, **Micro-Fetch Router**, **Typed Micro-DB** over pure D1 SQL, **Micro-Validator**), **Vue 3** (Admin SPA), **Vite 8**, and **Cloudflare Workers + D1**.

## Workspace Commands

```bash
# Development
bun run dev                    # Start unified Vite + Wrangler Worker dev server (apps/web)
bun run dev:admin              # Start standalone Admin SPA Vite dev server (apps/admin)

# Building & Plugins
bun run plugins:sync           # Fetch & generate RIN_PLUGINS community themes/modules
bun run build                  # Sync plugins, build Admin (/admin/), build Web Worker, and assemble assets
bun run build:web              # Build apps/web Worker only
bun run build:admin            # Build apps/admin (embedded base /admin/)

# Quality & Verification
bun run check                  # Run TypeScript 7 + @vue/content-mapper checks across workspace (turbo)
bun run lint                   # Run Biome lint + format checks
bun run lint:fix               # Auto-fix formatting and safe lint issues with Biome
bun run test                   # Run Bun unit tests across packages, web, and scripts

# Database & Deployment
bun run db:migrate:local       # Apply D1 migrations locally via Wrangler
bun run deploy                 # Build and deploy unified Worker via Wrangler
```

## Acyclic Architecture Boundaries (Strictly Enforced)

Dependencies flow strictly downward in this DAG:

1. `@openrin/contracts`, `@openrin/i18n`, `@openrin/markdown`, `@openrin/db`, `@openrin/ui`
   - Must NEVER import from `@openrin/core`, `@openrin/server`, `@openrin/theme-*`, or `apps/*`.
   - `@openrin/ui` must remain app-agnostic (no `vue-router`, no API client, no business logic).
2. `@openrin/core`, `@openrin/theme-sdk`
   - `@openrin/core` orchestrates RBAC, FeatureRegistry, batch readers, and D1 read sessions.
   - `@openrin/theme-sdk` provides the synchronous Micro-JSX SSR runtime (`@openrin/theme-sdk/jsx-runtime`), `RinTheme` contracts, and ViewModels without importing `@openrin/db` or `cloudflare:workers`.
3. `@openrin/theme-classic`, `@openrin/server`
   - Themes only consume `@openrin/theme-sdk`, `@openrin/ui`, `@openrin/i18n`, and `@openrin/contracts`. Themes MUST NEVER query D1 or read `cloudflare:workers` bindings directly.
   - `@openrin/server` defines the typed Micro-Fetch Router (`Router` + `app.lazy()`), `validateJson` middleware, WebCrypto auth, dynamic R2/S3 storage, Turnstile verification, `.zip` backup/import, and runtime handlers.
4. `apps/web`, `apps/admin`
   - `apps/web` wires lazy Micro-Fetch API + Workers-native Sync Micro-JSX SSR + built-in `@openrin/theme-classic` & build-time community themes/modules (`src/generated/plugins.ts`) + zero-Vue vanilla TS Islands + prose/analytics enhancer + embedded Admin assets (`/admin/`).
   - `apps/admin` communicates exclusively over HTTP (`@openrin/contracts`).

## Engineering & Code Hygiene Guardrails

- **Focused Files**: Keep modules small, cohesive, and single-purpose (target < 300 lines per file). Split large pages or services early.
- **No `.mjs` Source Files**: Use `.ts` or `.js` exclusively for source and config modules.
- **Vue 3 in Admin Only (Zero-Vue Public Blog, No React)**: `@openrin/ui` (zero-`reka-ui`) and `apps/admin` (with lightweight native `<textarea>` Markdown editor) use Vue 3 `<script setup lang="ts">` with explicit `defineProps<...>()` and `defineEmits<...>()` TypeScript types. Public blog islands (`apps/web/src/islands/*`) use zero-dependency vanilla TypeScript. Never add React dependencies.
- **Pure Less Styling (No Tailwind CSS)**: All stylesheets use `.less` with shared CSS variables from `@openrin/ui/styles/tokens.less`. Never re-introduce Tailwind CSS or utility-class soup.
- **Layout & UI Primitives (No Raw Layout `<div>`s)**: Compose `@openrin/theme-sdk` primitives (`Column`, `Row`, `Grid`, `Masonry`, `Container`, `Surface`, `Text`, `Avatar`, `Badge`, `Spacer`) in Sync Micro-JSX SSR/themes and `@openrin/ui` primitives (`RinColumn`, `RinRow`, `RinGrid`, `RinMasonry`, `RinContainer`, `RinCard`, `RinDialog`, `RinPopover`, `RinFileUpload`, `RinTextarea`, `RinInput`, `RinButton`, `RinBadge`, `RinEmptyState`, `RinToaster`, `RinTurnstile`) in Vue instead of raw flex/grid `<div>`s.
- **Zero-CLS Feedback & Modal Forms**: Use `toast` (`RinToaster`) for all one-time events (never layout-shifting inline alerts), and use `RinDialog` / `RinPopover` for forms rather than toggling inline DOM blocks.
- **Tree-Shaken Icon Library Only (No Hand-Written `<svg>` Icons)**: Use `lucide-vue-next` (always pass `:size="N"`, not `width`/`height`) in Vue and `<Icon icon={...} />` from `@openrin/theme-sdk` with `lucide` named imports in Micro-JSX SSR.
- **Declarative Routing & Page Registry**: Keep Worker routing declarative via `apps/web/src/lib/router.ts`, SSR dispatch via `apps/web/src/ssr/page-registry.tsx`, and API route-level lazy loading via `app.lazy(...)` in `packages/server/src/index.ts`.
- **Custom Form Controls**: Use `RinSelect`, `RinCheckbox`, and `RinFileUpload` from `@openrin/ui` instead of native `<select>`, `<input type="checkbox">`, or `<input type="file">`.
- **Strict TypeScript**: `strict: true` everywhere. Avoid `any`; validate all external inputs and request bodies with `@openrin/contracts` Micro-Validator (`v` / `validateJson`), and query D1 with `@openrin/db` Micro-DB helpers (`sql`, `findOne`, `findMany`, `insertRow`, `updateRow`, `deleteRow`).
- **Cloudflare `workerd` & Free Tier Discipline**:
  - Minimum required bindings are strictly **Worker + D1 (`DB`)**. Never make KV, Images, R2, or Queues mandatory. Dynamic Dashboard R2 bindings are auto-detected via `resolveR2Bucket`.
  - Keep `apps/web/src/worker.ts` ultra-lightweight so PoP cache hits avoid booting heavy SSR/API chunks.
  - Never import Node-only runtime APIs (`node:fs`, `node:child_process`, native addons) into Worker-bundled code (`packages/core`, `packages/server`, `packages/markdown/edge`, `apps/web/src`). `bun:sqlite` is permitted only inside `**/__tests__/**`, and `scripts/*` build-time tools run under Bun.
  - Use WebCrypto (`crypto.subtle`) for hashing, HMAC tokens, and password verification.
- **No Unsanitized HTML**: All user/editor HTML or SVG stored or rendered must pass through `sanitizeRenderedHtml` in `@openrin/markdown/edge`.
- **Conventional Commits**: Use conventional commit prefixes (`feat:`, `fix:`, `chore:`, `docs:`, `refactor:`, `test:`).
