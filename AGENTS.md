# AGENTS.md — Rin

Edge blogging platform: Cloudflare Workers + D1, Workers-native micro-frameworks (Sync Micro-JSX, Micro-Fetch Router, Micro-DB, Micro-Validator), Vue 3 Admin SPA, Vite 8.

## Commands

`bun run`: `dev` (Worker), `dev:admin`, `build` (syncs plugins + admin + web), `check`, `lint`, `lint:fix`, `test`, `db:migrate:local`, `deploy`, `blog:version`, `blog:verify`.

## Branch & Release Train

- **Branches**:
  - `main`: sole integration & release branch (**source-only `dev`**; never publishes a `dev` tag to npm). Features and bugfixes land directly on `main` (kept CI-green and verified on the live demo site).
  - `legacy`: archived Rin v0 branch, frozen at `v0.3.2` (includes `rin-export-v2` `.zip` export for migration to v1).
- **Direct-from-`main` releases & Adaptive Patch Train**: trigger `.github/workflows/release.yml` (`workflow_dispatch` on `main`, input `version=X.Y.Z`) to lock SDK, verify, tag `vX.Y.Z`, advance `main` to `X.Y.(Z+1)-dev`, and automatically chain `publish-blog.yml` via `gh workflow run` (no `RELEASE_BOT_TOKEN` required; skipped if `RELEASE_BOT_TOKEN` is set so the tag push triggers `publish-blog.yml`). `.github/workflows/auto-release.yml` polls every 30 min (`15,45 * * * *`; pause with repo var `AUTO_RELEASE_ENABLED=false`) using **2h quiet debounce + 8h hard max-wait + 10m settle buffer** (overridable via `AUTO_RELEASE_QUIET_MINUTES`, `AUTO_RELEASE_MAX_WAIT_MINUTES`, `AUTO_RELEASE_SETTLE_MINUTES`), waits for `HEAD` CI green, and dispatches `release.yml` automatically (also cascades immediately on `sdk-released` dispatch or when `@openrin/cli@release` exceeds the pinned SDK). Fix issues by shipping patch releases (`X.Y.(Z+1)`).
- **npm Release Channels (2 primary + `rc`/`alpha` compat aliases)**: `release` (`latest` + `release`) and `nightly` (daily `01:30 UTC`, skips when no non-doc commits landed since the last `v*-nightly.*` tag). `scripts/lib/dist-tags.ts` enforces monotonic forward-only cascading dist-tags (`release <= rc <= alpha <= nightly`), never downgrading a newer tag. Reject any `*-dev*` tags.
- **Official User Installation**: `openRin/rin-template` is the **sole official user installation/deployment method**; cloning and building `openRin/Rin` `main` is strictly for contributors.

## Issue & PR Fix Protocol

- Keep fixes tightly scoped to the issue without unrelated refactors; add/update regression tests when behavior changes.
- Verify locally (`bun run build && bun run check && bun run lint && bun run test`) and record concise verification evidence in the PR.
- Link issues with `Fixes #N` (or `Closes #N`) in PRs/commits so `notify-released-issues.yml` automatically labels and notifies issues on release tags.
- Cherry-pick qualifying fixes to active `release/*` branches when applicable; leave concise `en_US` status comments on issues and let `notify-released-issues.yml` post release-channel notifications and close issues on stable `release`.

## Acyclic DAG (strictly downward `@openrin/*`)

1. `contracts`, `jsx`, `i18n`, `markdown`, `db`, `ui` (Vue 3 + `./ssr` + `./dom`), `plugin-kernel` — app-agnostic foundation packages published in `openRin/sdk`.
2. `edge-core` — Zero-business-logic Cloudflare empty-shell kernel (`drivers`, `static`, `live`, `resources`, `worker`); depends only on `contracts` and `plugin-kernel`.
3. `core`, `theme-sdk`, `admin-runtime`, `admin-ui`, `blog-core` — `core`/`theme-sdk`/`admin-runtime`/`admin-ui` live in `openRin/sdk`; `packages/blog-core` holds Rin's blog-specific D1 fast-readers, FTS/tag helpers, and `@openrin/db` `DbTables` augmentation.
4. `theme-classic`, `server` — themes only import `jsx`, `ui/ssr`, `ui/dom`, `theme-sdk`, `i18n`, `contracts` (never D1/`cloudflare:workers`); `RinTheme` must export `Layout: (props: ThemeLayoutProps) => SsrNode`. `@openrin/server` is a pure empty-shell API/runtime kernel from `openRin/sdk`.
5. `plugins/*` + `@openrin/plugin-*` (`openRin/sdk`) — 9 generic platform plugins (`admin-console`, `auth`, `turnstile`, `oauth-oidc`, `renderer-jsx`, `themes`, `notifications`, `modules`, `mcp`) live in `@openrin/plugin-*` (`openRin/sdk`), `@openrin/theme-classic` lives in `packages/theme-classic`, and 14 built-in blog plugins (`entries`, `media`, `tags`, `categories`, `revisions`, `comments`, `search`, `moments`, `friends`, `analytics`, `analytics-insights`, `ai-summary`, `importer`, `r2-mirror`) live in `plugins/*` with `rin.plugin.json` (`manifestVersion: 2`); `openRin/plugin-db-migrator` is a standalone official plugin installed via `RIN_PLUGINS`; 5 locked core plugins (`admin-console`, `auth`, `entries`, `renderer-jsx`, `modules`), configured via `rin.config.ts` and `@openrin/cli` (`openrin sync|build|dev|start|deploy`, where `openrin start` provides the Bun + SQLite self-hosted runtime).
6. `@openrin/web-host` & `@openrin/admin-app` (`openRin/sdk`) — zero-`apps/` dynamic runtime shells generated into `.rin/generated/*` by `@openrin/cli`: `worker-hooks.ts` wires Rin's `queryParamCacheRoutes`, `metaExtraRoutes`, and `r2-mirror` hooks into `@openrin/web-host`.

## Rules

- **Files**: Target <300 lines/file. No `.mjs` (`.ts`/`.js` only).
- **Frameworks**: Vue 3 (`<script setup lang="ts">`, typed `defineProps`/`defineEmits`) in `@openrin/ui`, `@openrin/admin-app` (`openRin/sdk`), and admin plugins (native `<textarea>` Markdown editor). Island scripts (`plugins/*/src/island*.ts`) are zero-Vue vanilla TS. Never add React.
- **Styling & Theme Boundaries**: Pure `.less` consuming global `var(--rin-*)` CSS custom properties directly — **never** write bare `@import "@openrin/ui/styles/*.less"` in plugins/themes; no Tailwind. Themes customize comment UI via `--rin-comment-*` CSS custom properties and construct pagination links with `buildPaginationHref` from `@openrin/theme-sdk`. `openrin check-styles` (part of `bun run lint`) bans left accent borders (`border-left*` / `border-inline-start*` / `box-shadow: inset <non-zero-x> 0 ...`), permitting only explicitly annotated `/* allow-left-border: <reason> */` non-rounded structural lines (and unconditionally rejecting non-zero left `border-radius` + left border).
- **Plugin-Local i18n**: Keep plugin translations inside each plugin's `src/i18n/` and register Admin dictionaries via `admin.addLocaleLoader(...)` (and server error strings in `src/server.ts`) rather than coupling plugin keys into `@openrin/i18n` or `@openrin/blog-core`.
- **Cache Scope Helpers**: Use typed helpers from `@openrin/server/cache-scope` (`cacheScopeMiddleware`, `setCacheScope`, `resourceCacheScope`, `getCacheScope`, `isStaticSyncDeferred`, `skipD1Bookmark`) instead of hardcoding raw `X-Rin-Cache-Scope` / `X-Rin-Mirror-Deferred` header strings.
- **UI & Forms**: Use `@openrin/jsx` + `@openrin/ui/ssr` (SSR) and `@openrin/ui` `Rin*` (Vue) layout/UI primitives instead of raw flex/grid `<div>`s, and `RinSelect`/`RinCheckbox`/`RinFileUpload` over native inputs.
- **Dynamic-Height List First-Screen Rule**: On pages with dynamically growing lists, tables, or card feeds, avoid large height blocks above them and **never place other feature sections or guide cards below them** (footer excluded), ensuring ample above-the-fold list height; disclose helper notes or setup guides via a top-toolbar button + Popover/Dialog, or move them into a separate tab. Every list view (Admin and public) must support pagination (use `<AdminPagination>` from `@openrin/admin-ui` in Admin).
- **Feedback & Modals**: Zero-CLS `toast` (`RinToaster`) over inline alerts; `RinDialog`/`RinPopover` over toggled inline form blocks.
- **Icons**: No hand-written `<svg>`. Use `lucide-vue-next` (`:size="N"`, not `width`/`height`) in Vue; `<Icon icon={...} />` (`@openrin/ui/ssr` + `lucide`) in SSR.
- **Routing**: Declarative via `@openrin/web-host` (`worker-hooks.ts`, `ssr/page-registry.tsx`) and `app.lazy(...)` in `@openrin/server`.
- **Types & Data**: `strict: true`, avoid `any`. Validate inputs with `@openrin/contracts` (`v`/`validateJson`); query D1 via `@openrin/db` helpers (`sql`, `findOne`, `findMany`, `insertRow`, `updateRow`, `deleteRow`).
- **Workers & Free Tier**: Worker + D1 (`DB`) + Queue (`TASK_QUEUE`, `max_batch_size: 1`) are required (`waitUntil` is banned in production code; heavy tasks run asynchronously in Queue). Never require KV/Images/R2 (auto-detect R2 via `resolveR2Bucket`; support signed R2/S3 uploads). Keep `worker-hooks.ts` and `@openrin/web-host` ultra-light for PoP cache hits and R2 Write-Through Mirror. Use Workers-native APIs (`HTMLRewriter`, `CompressionStream("deflate-raw")`, `node:crypto` `scrypt`/`timingSafeEqual`, `node:buffer`); no Node-only `node:fs`/`node:child_process`/native addons in Worker code (`packages/blog-core`, `plugins/*/src`, `worker-hooks.ts`; `bun:sqlite` only in tests). `@openrin/cli` defaults new D1 databases to `"apac"` (`D1_LOCATION` / `DB_LOCATION` override).
- **HTML vs. SVG Safety (Strict Separation)**:
  - All stored/rendered user/editor **HTML** must pass `sanitizeRenderedHtml` (`@openrin/markdown/edge` via native `HTMLRewriter`).
  - All **SVG** inputs/slots (uploaded SVGs, custom icons, badges, nav/theme SVGs) **MUST** pass **`sanitizeSvg`** (`@openrin/markdown/edge`) — **NEVER** pass SVG through `sanitizeRenderedHtml` and **NEVER** write ad-hoc regex SVG cleaners. Inside SVG `<style>` blocks and inline `style` attributes, always decode CSS backslash escapes (`\hex` / `\.`) before filtering dangerous constructs (`url(`, `@import`, `expression(`, `javascript:`, `behavior`, `-moz-binding`).
- **No Cover Image Inside Entry Pages**: Cover images are exclusively for list/feed cards and OpenGraph/Twitter meta (`og:image`). NEVER render cover images inside article detail pages or reintroduce `showCoverInEntry`.
- **Edge Cache, Security & D1 Pitfalls**:
  - Every public `POST` mutation that does NOT modify public SSR pages (e.g. `/entries/:slug/unlock`, `/analytics`) MUST call `setCacheScope(c, "none")` + `skipD1Bookmark(c)`.
  - Never put `name="password"` on JS-hydrated unlock inputs (prevents pre-hydration GET `?password=...` leaks); bind `submit` listeners synchronously before any `await`.
  - D1 binds JS numbers as `REAL` — always wrap SQL integer division in `CAST(... AS INTEGER)`.
  - Never use `:where(.class)` for layout rules that must override `reset.less` (`ul, ol { padding: 0 }` has `(0,0,1)` > `(0,0,0)`).
  - Keep every in-memory `Map`/rate-limiter/cache strictly bounded with TTL/LRU eviction, and `scrypt` within Workers Free Tier 10 ms CPU (`N=1024, r=8, p=1`).
  - Outbound user-URL fetches (webhooks, feed fetchers, remote imports) MUST check `isBlockedRemoteHost` on the initial URL and every redirect hop (`redirect: "manual"`), with `AbortSignal.timeout(...)` and streaming byte caps.
  - Binary upload endpoints (e.g. `PUT /signed-put/:token`) MUST verify actual payload byte size (never trust `Content-Length` alone) and validate file magic bytes for non-SVG images.
  - Importers (archive, comments, friends) MUST sanitize all imported URLs to safe `http:`/`https:` (or relative) protocols before storing.
  - Rate limiters MUST always receive the real `c.env` binding — never pass `{}` as a dummy env.
  - Auth/PAT caches (e.g. `mcpAuthCacheByDb`) MUST be invalidated synchronously on PAT revocation or user disable/ban/role-change/delete.
- **Docs Sync (Mandatory)**: Whenever architecture, built-in/official plugins, Worker handlers/bindings, env vars, plugin SDK APIs, or user-facing features change, MUST update the bilingual docs in `docs/zh_CN/` and `docs/en_US/` (and `../docs/ssg.config.ts` if sidebar items change) in the same task without waiting to be asked. Every page's `# H1` MUST exactly match its sidebar title in `ssg.config.ts`. **All plugins must include screenshots in docs**: every built-in (`docs/{zh_CN,en_US}/catalog/*.md`) and official ecosystem plugin doc MUST include real 2K screenshots (`2880x1800`, captured at `1440x900 @ 2x`), processed via `../docs/scripts/optimize-screenshots.ts` and referenced as `/screenshots/<name>.webp` in both `zh_CN` and `en_US`. In user-facing guides (`guide/*`, especially `user-handbook.md`), outline headings (`##`/`###`) MUST stay short and human-readable—do NOT append plugin IDs, internal keys, URLs, or unnecessary English jargon unless strictly necessary.
- **Commits**: Conventional (`feat:`, `fix:`, `chore:`, `docs:`, `refactor:`, `test:`).
