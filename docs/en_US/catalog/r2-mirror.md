# Static Page Cache

> For the site-owner overview, setup walkthrough, and FAQ, read the **[Static Page Cache Guide](../r2-mirror.md)** first. This page documents Admin cache policy settings and developer hooks/queues.

`r2-mirror` pre-renders public pages into Cloudflare R2 as static HTML whenever `SITE_BUCKET` is bound, delivering static-site speed with near-zero D1 reads.

**Plugin ID**: `r2-mirror` · **Default**: Yes · **Admin Entry**: Settings → Static Page Cache · **Optional Bindings**: `SITE_BUCKET`, `TASK_QUEUE`

- **Granular incremental sync**: Edits to entries, comments, moments, or friends re-render only affected paths instead of rebuilding the whole site.
- **Global dirty notice**: Only site-wide changes (theme, navigation, settings) mark the cache dirty and prompt a one-click rebuild in the bottom-right Admin overlay.
- **Zero-secret deploy refresh**: Automatically triggers a background rebuild via a one-time nonce when client asset hashes change on deploy.


## Screenshots

![Static Page Cache status and Cache-Control policy configuration in Site Settings](/screenshots/plugin-r2-mirror-admin.webp)

## Admin Settings

Under **Admin → Settings**, this plugin registers two sections:

- **Static Page Cache (`site-mirror`)**: Shows `SITE_BUCKET` binding status, cached page count, cache epoch, live job progress, and the **Full Rebuild** trigger.
- **Cache Policy (`r2-cache`)**: Configures `Cache-Control` header policy for objects written to R2 (`site_settings` key `r2.cache`), invalidating meta caches on save.

<details>
<summary>Developer Reference (Worker Hooks, API, Queues, R2 Keys & cache-scope)</summary>

### Worker Lifecycle Hooks (`worker-hooks.ts`)

Exports `./types`, `./mirror`, and `./mirror-hooks` for `@openrin/web-host`:

1. `onApiKernelInit: registerMirrorKernelService` — Registers `mirrorSync` service for async full rebuilds.
2. `onAfterApiMutation: handleMirrorAfterApiMutation` — Uses `@openrin/server/cache-scope` and path classification:
   - `"none"`: Skipped (analytics, media, tokens, notifications, migrations).
   - `"entry" | "comment" | "moments" | "friends"` (supports batch `entry:1,2` and declarative resources): Enqueues incremental `mirror:sync` carrying `X-D1-Bookmark`.
   - `"full"` (explicit global allowlist only): Writes `_rin_mirror_dirty.json` and sets `X-Rin-Mirror-Rebuild-Required: 1`, surfaced by the `root:overlay` prompt.
3. `onQueueBatch: handleMirrorQueueBatch` — Consumes `mirror:sync`, `mirror:render-batch`, and `mirror:finalize`, plus `entries:compile-translation` and `media:rewrite-urls`.

### HTTP API

| Method | Path | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/admin/mirror/status` | `site:manage` | Binding status, page count, epoch, progress (auto-times out after 120s), and `needsRebuild` |
| `POST` | `/api/v1/admin/mirror/sync` | `site:manage` | Start full rebuild (`?background=1` returns `202`) |
| `POST` | `/api/v1/mirror/deploy-refresh` | One-time `X-Rin-Deploy-Nonce` | Constant-time checks & deletes `_rin_mirror_deploy_nonce.json`, then queues rebuild (`202`, `cache-scope: none`) |

### Queue Messages

| Task `type` | Purpose |
| :--- | :--- |
| `mirror:sync` | Deduplicates by `origin + scope + entryId` within each batch; splits large plans into chunks |
| `mirror:render-batch` | Renders `paths` in parallel to R2 with per-chunk receipts; triggers `mirror:finalize` once via atomic lock |
| `mirror:finalize` | Merges receipts, bulk-deletes stale keys, writes manifest, clears dirty flag, and runs Zone Cache Purge |

### R2 Keys & Metadata Files

- **Path mapping**: `/` → `index.html`; `/post/hello` → `post/hello/index.html`; `/en/archive` → `en/archive/index.html`; `robots.txt`, `sitemap.xml`, `sitemap.xsl`, `rss.xml`, `atom.xml`, and `feed.json` (plus locale prefixes) keep their exact paths.
- **Metadata**: `_rin_mirror_manifest.json`, `_rin_mirror_progress.json`, `_rin_mirror_dirty.json`, `_rin_mirror_assets_hash.json`, `_rin_mirror_deploy_nonce.json` (5-min TTL).

### Controlling Cache Scope in Custom Plugins

Always use the typed helpers from `@openrin/server/cache-scope` instead of raw header strings:

```ts
import {
  cacheScopeMiddleware,
  resourceCacheScope,
  setCacheScope,
  skipD1Bookmark,
} from "@openrin/server/cache-scope";

app.use("*", cacheScopeMiddleware("none"));
setCacheScope(c, resourceCacheScope("entry", entryId));
setCacheScope(c, resourceCacheScope("entry", entryId), { deferStaticSync: true });
skipD1Bookmark(c);
```

</details>
