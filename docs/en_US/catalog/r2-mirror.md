# Static Page Cache

`r2-mirror` (`@openrin/plugin-r2-mirror`) is Rin's Static Page Cache and R2 cache-header configuration plugin. When a static page cache R2 bucket (`SITE_BUCKET`) is bound, it pre-renders public SSR pages, RSS/Atom/JSON feeds, `sitemap.xml`, and `robots.txt` into Cloudflare R2 for static-site speed with near-zero Worker CPU and D1 reads. On content mutations, it uses `TASK_QUEUE` to incrementally or fully re-render affected paths in chunks and optionally purge Cloudflare Zone edge caches.

## Architecture & Directory Layout

Source lives in `plugins/r2-mirror/`. Its `package.json` exports `./types`, `./mirror`, and `./mirror-hooks` so the site's root `worker-hooks.ts` can wire it into `@openrin/web-host`:

```text
plugins/r2-mirror/
├── rin.plugin.json
├── package.json
└── src/
    ├── server.ts                            # Server entry: /v1/admin/mirror & /v1/mirror routes + r2Cache settings section
    ├── admin.ts                             # Admin entry: settings cards, bottom-right floating prompt & response header hook
    ├── server/
    │   ├── routes.ts                        # Admin routes (GET /status, POST /sync) & POST /v1/mirror/deploy-refresh
    │   ├── mirror.ts                        # Static page cache sync helpers re-export
    │   ├── mirror-hooks.ts                  # Worker hooks: onApiKernelInit / onAfterApiMutation / onQueueBatch
    │   ├── mirror-queue.ts                  # mirror:sync deduplication & coalescing dispatcher
    │   └── types.ts                         # MirrorSyncHandler contract
    ├── mirror/
    │   ├── paths.ts                         # Path-to-R2-key mapping, mutation classifier & purge URL builder
    │   ├── plan.ts                          # Incremental/full sync plan generator (with localized path expansion)
    │   ├── render.ts                        # Internal SSR batch renderer writing to R2
    │   ├── storage.ts                       # Manifest/progress/dirty markers, D1 bookmark sessions & Zone purge
    │   ├── sync-chunked.ts                  # Parallel Queue fan-out chunk renderer (sendBatch + isolated chunk receipts + atomic lock)
    │   ├── sync-chunked-finalize.ts         # Receipt aggregator, native bulk R2 delete, manifest write & Zone purge finalizer
    │   ├── sync-direct.ts                   # Direct sync runner
    │   └── types.ts                         # Manifest, progress, dirty & deploy nonce key + batch size constants
    ├── deploy/
    │   ├── deploy-hooks.ts                  # prepareConfig / postDeploy hooks (0 R2 asset uploads + auto HTML refresh)
    │   ├── sync-r2-mirror.ts                # 5 Worker Routes (/api/*, /blob/*, /assets/*, /fonts/*, /admin/*) & bucket guard
    │   ├── lib-r2-deploy-refresh.ts         # Client assets SHA-256 fingerprint & single-use nonce refresh trigger
    │   ├── lib-r2-zone-rules.ts             # Zone Transform Rules (2 HTML rewrites) & R2 Cache Rule (excludes static prefixes)
    │   ├── lib-r2-zone-ops.ts               # Bootstrap redirect index & Zone URL purge helpers
    │   └── cf-r2-mirror-api.ts              # R2 bucket, custom domain & Zone lookup APIs
    └── admin/
        ├── SiteMirrorSettingsSection.vue    # "Static Page Cache" settings section
        ├── SiteMirrorCard.vue               # Status summary, progress bar & manual full sync trigger
        ├── R2CacheSettingsSection.vue       # Cache Policy (Cache-Control) editor
        ├── MirrorSystemNotice.vue           # Fixed bottom-right floating refresh prompt (root:overlay slot)
        └── use-mirror-sync.ts               # Polling & refresh-state reactive store
```

### Worker Lifecycle Integration (`worker-hooks.ts`)

The site's root `worker-hooks.ts` binds three hooks into `@openrin/web-host`:

1. `onApiKernelInit: registerMirrorKernelService` — Registers the `mirrorSync` kernel service so admin routes can enqueue full background rebuilds.
2. `onAfterApiMutation: handleMirrorAfterApiMutation` — Inspects successful API mutations using `X-Rin-Cache-Scope` or `classifyMirrorMutation`:
   - `scope === "none"` (analytics, media, tokens, notifications, migrations, and any unknown route outside the site-wide allowlist): ignored.
   - `scope === "entry" | "comment" | "moments" | "friends"` (including multi-entry batches like `entry:1,2` / `comment:1,2`, incremental `/:slug` updates for legacy `type='page'` rows, and declarative `/api/v1/admin/resources/{friends,moments}/*` routes): forwards `X-D1-Bookmark` (preserving D1 read-after-write consistency) and enqueues a `mirror:sync` incremental job without escalating to a full rebuild.
   - `scope === "full"` (strictly allowlisted site-wide routes—theme, site settings including navigation menu, modules, import, auth profile, demo rollback): writes `_rin_mirror_dirty.json` to R2 and sets `X-Rin-Mirror-Rebuild-Required: 1` on the response so admins can trigger one consolidated full rebuild from the bottom-right floating prompt.
3. `onQueueBatch: handleMirrorQueueBatch` — Consumes `mirror:sync`, `mirror:render-batch`, and `mirror:finalize`, and reacts to default queue tasks `entries:compile-translation` (triggers per-entry incremental sync) and `media:rewrite-urls` (marks static cache dirty).

## Manifest & Capabilities

| Field | Value |
| --- | --- |
| `manifestVersion` | `2` |
| `id` | `r2-mirror` |
| `kind` | `plugin` |
| `defaultEnabled` | `true` |
| `server` | `./src/server.ts` |
| `admin` | `./src/admin.ts` |
| `serverCapabilities.routes` | `["/v1/admin/mirror", "/v1/mirror"]` |
| `serverCapabilities.events` | `["admin:settings-sections"]` |

Server dependencies: `inject: { required: ["router"], optional: ["mirrorSync"] }`.

### Settings Section (`admin:settings-sections`)

`src/server.ts` appends the `r2Cache` section stored in `site_settings` under `r2.cache` (`SETTING_KEYS.R2_CACHE_CONFIG`), controlling `Cache-Control` headers written to cached R2 objects and invalidating meta setting caches via `invalidateMetaSettingCaches` on write.

## HTTP API, Queue & R2 Metadata Contracts

### Admin HTTP API

All routes require `site:manage`:

| Method & Path | Description |
| --- | --- |
| `GET /api/v1/admin/mirror/status` | Returns `MirrorStatusDTO`: `bound`, `bindingName`, `initialized`, `pageCount`, `epoch`, `siteOrigin`, `job` (stale `running` jobs older than 120s are reported as timed-out failures), `needsRebuild`, and `dirtyUpdatedAt`. |
| `POST /api/v1/admin/mirror/sync` | Enqueues a full static page cache rebuild. Requires `SITE_BUCKET` and `TASK_QUEUE`. Supports `?background=1` and returns `202 Accepted` with the initial `job`. |
| `POST /api/v1/mirror/deploy-refresh` | Zero-secret deploy auto-refresh endpoint (no admin session required). Validates `X-Rin-Deploy-Nonce` against `_rin_mirror_deploy_nonce.json` in `SITE_BUCKET` using constant-time `timingSafeEqual` + expiry check, deletes the single-use nonce immediately before dispatching, enqueues an async full chunked rebuild via `TASK_QUEUE`, and returns `202 { ok: true, queued: true }` with `X-Rin-Cache-Scope: none` and D1 bookmark skipped. |

### Queue Task Types

| Task `type` | Behavior |
| --- | --- |
| `mirror:sync` | Entry point message; deduplicates by `origin + scope + entryId` within a batch and collapses into a single full rebuild if any message has `scope === "full"`. Small plans (`<= MIRROR_BATCH_SIZE`) finish inline; larger plans fan out into chunked messages. |
| `mirror:render-batch` | Renders an assigned `paths` chunk in parallel into R2, writes an isolated chunk receipt (with legacy sequential `offset` compatibility), updates progress monotonically, and claims an atomic R2 conditional-put lock to enqueue `mirror:finalize` once all chunks finish. |
| `mirror:finalize` | Aggregates all chunk receipts, bulk-deletes stale R2 keys, writes `_rin_mirror_manifest.json`, clears `_rin_mirror_dirty.json` (if no newer write intervened), purges Cloudflare Zone URLs, and bulk-cleans temporary job keys. |

### R2 Key Mapping & Metadata Objects

- **Path mapping (`mirror/paths.ts`)**:
  - `/` -> `index.html`
  - `/post/hello` -> `post/hello/index.html`
  - `/en/archive` -> `en/archive/index.html`
  - Exact feed/meta files (`robots.txt`, `sitemap.xml`, `rss.xml`, `atom.xml`, `feed.json`, and localized variants) keep their literal path as the R2 key.
- **Metadata objects**:
  - `_rin_mirror_manifest.json`: Current `epoch`, full cached key list, and `entryKeys` map.
  - `_rin_mirror_progress.json`: Live progress for chunked background syncs.
  - `_rin_mirror_dirty.json`: Tracks full-rebuild-required mutations.
  - `_rin_mirror_assets_hash.json`: Stores the SHA-256 fingerprint of client `assets/` and `fonts/` from the last refreshed deploy.
  - `_rin_mirror_deploy_nonce.json`: Short-lived (5 min) single-use 32-byte hex nonce written by `postDeploy` and deleted on first valid verification.

### Admin Slots & Response Header Hook

`src/admin.ts` registers:
- `settings:sections`: `site-mirror` (`order: 5`) and `r2-cache` (`order: 8`).
- `root:overlay`: `mirror-notice` (`order: 20`), rendered as a fixed bottom-right floating card (offset above the demo-mode pill when active, hidden on `/login` and `/setup`), triggered when `onApiResponse` detects `X-Rin-Mirror-Rebuild-Required: 1` or when `admin:refresh-notices` fires.

## Database Tables & Migrations

No dedicated database tables or migrations. Cache policy lives in `site_settings` (`r2.cache`), while static page manifests and job progress are stored in the bound R2 bucket.

## Configuration & Extension Examples

1. Bind `SITE_BUCKET` (R2) and `TASK_QUEUE` (Cloudflare Queue) in `wrangler.jsonc`, and set `SITE_ORIGIN` (e.g., `https://blog.example.com`) so background queue consumers know the canonical origin.
2. Optionally configure Cloudflare Zone Purge credentials to evict stale edge cache entries after static cache updates.
3. Custom plugins should use the typed helpers from `@openrin/server/cache-scope` to control static cache invalidation precisely (avoid hardcoding raw header strings):

```ts
import {
  cacheScopeMiddleware,
  resourceCacheScope,
  setCacheScope,
  skipD1Bookmark,
} from "@openrin/server/cache-scope";

// Skip static cache sync across an internal or analytics route group
app.use("*", cacheScopeMiddleware("none"));

// Incrementally re-render one or more entries and their dependent lists/feeds
setCacheScope(c, resourceCacheScope("entry", entryId));
setCacheScope(c, resourceCacheScope("comment", entryIds));

// Defer static cache sync when the plugin enqueues updates itself (X-Rin-Cache-Defer-Sync)
setCacheScope(c, resourceCacheScope("entry", entryId), { deferStaticSync: true });

// Optionally skip D1 read-replication session bookmark propagation
skipD1Bookmark(c);
```
