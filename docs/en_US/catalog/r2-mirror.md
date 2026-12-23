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
2. `onAfterApiMutation: handleMirrorAfterApiMutation` uses the public inputs recorded for each page in `_rin_mirror_deps.json`. Draft edits, pending-only moderation and backend-only settings skip rendering.
   - Content changes refresh readers of the changed inputs. Body-only edits wait for compilation.
   - Structural changes compare current routes with the last manifest. The mirror renders new pages, dependency matches and affected archive pages, including parent categories. It deletes obsolete routes even when there is nothing to render.
   - Global changes, empty manifests, missing or invalid dependency indexes and oversized jobs trigger a full rebuild. Pagination follows each locale’s translation settings.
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
| `mirror:sync` | Merges paths and structural changes by origin. Queue writes and conflicting D1 bookmarks use `first-primary`. Jobs over 16,384 UTF-8 bytes become compact full rebuilds. |
| `mirror:render-batch` | Renders `paths` in parallel to R2 with per-chunk receipts; triggers `mirror:finalize` once via atomic lock |
| `mirror:finalize` | Merges receipts, bulk-deletes stale keys, writes manifest, clears dirty flag, and runs Zone Cache Purge |

Tracked jobs publish one generation at a time. Mutations arriving during publication can schedule a follow-up. Combined jobs finish after the manifest and dependencies are saved. If a publisher stops reporting progress for ten minutes, a waiting job can take over with a full rebuild. Retrying a failed job preserves newer work. Direct R2 reads can still show the previous version while the queue drains.

### R2 Keys & Metadata Files

- **Path mapping**: `/` → `index.html`; `/post/hello` → `post/hello/index.html`; `/en/archive` → `en/archive/index.html`; `robots.txt`, `sitemap.xml`, `sitemap.xsl`, `rss.xml`, `atom.xml`, and `feed.json` (plus locale prefixes) keep their exact paths.
- **Metadata**: `_rin_mirror_manifest.json`, `_rin_mirror_deps.json`, `_rin_mirror_summary.json`, `_rin_mirror_dirty.json`, `_rin_mirror_assets_hash.json`, `_rin_mirror_deploy_nonce.json` (5-min TTL).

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
