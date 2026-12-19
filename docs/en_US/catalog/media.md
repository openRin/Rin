# Media Library

`media` is Rin's media asset and object storage plugin. It auto-detects Cloudflare R2 bindings and supports S3-compatible object storage, two-step presigned uploads, Cloudflare Images or browser-driven responsive image variants, cross-content reference tracking, bulk media URL host rewriting, and unindexed (orphan) bucket object cleanup.

## Architecture Overview

1. **Dual storage & upload pipelines**: Automatically detects bound R2 buckets via `resolveR2Bucket(env)` and supports Admin-configured S3 credentials (`storage.s3`). Supports both single-request `POST /upload` (`multipart/form-data` or JSON `sourceUrl`/`dataBase64`) and two-step signed uploads (`POST /presign` → direct S3 PUT or Worker `PUT /signed-put/:token` → `POST /complete`). SVG uploads are sanitized via `sanitizeRenderedHtml`.
2. **Responsive image variants & SSR injection**: When Cloudflare Images is bound, variants are generated asynchronously via the `media-compress` Queue task; otherwise, the Admin SPA can generate variants client-side and upload them via `/:id/variants` or `/presign`. On the SSR side, `media` injects `variantsByUrl` into entry lists/details and exposes the `ssrMedia` service.
3. **Decoupled cross-plugin event contract**: Handles `media:sync-references`, `media:store-image`, `media:extract-keys`, and `media:start-url-rewrite` so `entries`, `comments`, `moments`, and `friends` can store images and track references without hard package coupling.

```text
plugins/media/
├── rin.plugin.json
└── src/
    ├── server.ts                  # Server plugin entry, storage settings, Queue handlers & media:* listeners
    ├── server/
    │   ├── routes.ts              # /v1/admin/media router (unauthenticated signed-put + permissioned routes)
    │   ├── routes-assets.ts       # List, single/batch delete & cleanup-unused
    │   ├── routes-upload.ts       # /upload (multipart/JSON) & /:id/variants
    │   ├── routes-signed.ts       # /presign & /complete
    │   ├── routes-signed-token.ts # HMAC-SHA256 token helpers & PUT /signed-put/:token
    │   ├── routes-unexpected.ts   # /unexpected scan & /unexpected/delete
    │   ├── routes-compress.ts     # /compress-batch & status
    │   ├── routes-rewrite.ts      # /rewrite-urls host migration job
    │   ├── fast-reader.ts         # media_variants batch lookup & FastBatchContributor
    │   ├── storage-helpers.ts     # Size guards, MIME guessing & active compression lock
    │   └── mcp-tools.ts           # 5 MCP tool definitions
    ├── lib/                       # Upload storage, compression jobs, reference sync/backfill & URL rewrite
    ├── migrations.ts              # 0001_init_media.sql
    ├── ssr.tsx                    # Provides ssrMedia service & extends entries/entry SSR batches
    ├── admin.ts                   # Provides admin media service (ImagePickerDialog), route & settings section
    └── admin/                     # MediaPage, ArticleImagePickerDialog, StorageSettingsSection, etc.
```

## Manifest & Capabilities

| Manifest Field | Value |
| :--- | :--- |
| `id` | `media` |
| `defaultEnabled` / `locked` | `true` / `false` |
| `ownedTables` | `["media_assets", "media_variants", "media_references"]` |
| Entrypoints | `server: ./src/server.ts`, `ssr: ./src/ssr.tsx`, `admin: ./src/admin.ts`, `migrations: ./src/migrations.ts` |
| `serverCapabilities.routes` | `["/v1/admin/media"]` |
| `serverCapabilities.events` | `["entry:after-batch", "public:entries-contributors", "public:entry-contributors", "admin:settings-sections", "media:sync-references", "media:store-image", "media:extract-keys", "media:start-url-rewrite"]` |
| `serverCapabilities.services` | `["queue", "mcp"]` |
| Server DI `inject` | Required: `["router"]`; Optional: `["queue", "mcp", "db"]` |
| SSR DI | `inject: ["ssr"]`; provides `ctx.provide("ssrMedia", { fetchVariants })` |
| Admin DI | `inject: ["admin"]`; provides `ctx.provide("media", { ImagePickerDialog })` |

**Queue tasks & settings**:
- **Queue tasks**: `media-compress` (Cloudflare Images variant generation), `media:backfill-refs` (staged `light`/`moments`/`comments`/`entries` reference backfill), `media:rewrite-urls` (chunked URL host rewrite across DB tables).
- **Settings section**: Registers `id: "storage"` (`storage.s3` key, masked `s3SecretAccessKey`). When a static page cache bucket is bound, enforces that `s3AccessHost` uses a distinct origin from the static site origin and calls `invalidateMetaSettingCaches` on write.
- **Public media URLs & browser-direct CORS**:
  - With a dedicated media host (`s3AccessHost`), public media URLs look like `https://media.example.com/uploads/2026/12/<uuid>.webp`; without one, Rin falls back to the Worker proxy route `https://blog.example.com/blob/uploads/2026/12/<uuid>.webp`.
  - When using R2/S3 browser-direct presigned uploads (`s3-presigned`), configure your bucket's CORS policy to allow your site origin:
    - `AllowedOrigin`: `https://blog.example.com`
    - `AllowedMethods`: `PUT`, `GET`, `HEAD`

## HTTP API & MCP Tools

### HTTP API

| Method | Path | Auth / Permission | Description |
| :--- | :--- | :--- | :--- |
| `PUT` | `/api/v1/admin/media/signed-put/:token` | Signed token (600s TTL) | Stream upload directly into R2/S3; sanitizes SVG payloads via `sanitizeRenderedHtml` |
| `GET` | `/api/v1/admin/media` | `media:upload` | Paginated assets with reference counts and variants (non-admins see only own uploads) |
| `POST` | `/api/v1/admin/media/upload` | `media:upload` | Upload via `multipart/form-data` (with optional pregenerated variants) or JSON (`sourceUrl` / `dataBase64`) |
| `POST` | `/api/v1/admin/media/:id/variants` | Uploader or Admin | Store browser-generated image variants for an existing asset |
| `POST` | `/api/v1/admin/media/presign` | `media:upload` | Issue upload targets (`s3-presigned` or `worker-signed`) for asset + variants and a `completeToken` |
| `POST` | `/api/v1/admin/media/complete` | `media:upload` | Verify uploaded object(s) via `HEAD`, insert DB records, and enqueue `media-compress` if Images binding exists |
| `POST` | `/api/v1/admin/media/batch` | `media:upload` | Bulk delete assets and variants from storage and D1 (blocked during active compress job) |
| `POST` | `/api/v1/admin/media/cleanup-unused` | `media:upload` | Delete all accessible assets where `referenceCount === 0` |
| `DELETE` | `/api/v1/admin/media/:id` | Uploader or Admin | Delete a single asset and all its variant objects |
| `GET` | `/api/v1/admin/media/unexpected` | Admin only | Scan R2/S3 bucket objects not indexed in `media_assets` or `media_variants` (up to 1000 per scan) |
| `POST` | `/api/v1/admin/media/unexpected/delete` | Admin only | Delete unindexed storage keys (automatically skips any indexed key) |
| `GET` | `/api/v1/admin/media/compress-batch/status` | `media:upload` | Read batch compression job progress plus `imagesBound` and `queueBound` flags |
| `POST` | `/api/v1/admin/media/compress-batch` | `media:upload` | Start Queue compression (with Images binding) or return `pendingAssetIds` for browser mode |
| `GET` | `/api/v1/admin/media/blurhash-missing` | `media:upload` | List raster image assets missing `blurhash` with cursor pagination and total count |
| `POST` | `/api/v1/admin/media/blurhash-batch` | `media:upload` | Persist browser-encoded BlurHash values in a single D1 batch (max 50 items per request) |
| `GET` | `/api/v1/admin/media/rewrite-urls` | `site:manage` | Read current media URL host rewrite job status |
| `POST` | `/api/v1/admin/media/rewrite-urls` | `site:manage` | Enqueue a URL rewrite job targeting the configured `s3AccessHost` |

### MCP Tools

| Tool Name | Mutating | Required Permission | Description |
| :--- | :---: | :--- | :--- |
| `list_media` | No | `media:upload` | Paginated media list with `referenceCount`; optional `includeReferences` and `includeVariants` |
| `upload_media` | Yes | `media:upload` | Upload an image from `sourceUrl` or `dataBase64` and return its hosted `url` |
| `delete_media` | Yes | `media:upload` | Delete one asset by `id` or batch-delete via `ids` |
| `list_unexpected_media` | No | `site:manage` | Scan unindexed bucket objects under an optional `prefix` |
| `delete_unexpected_media` | Yes | `site:manage` | Delete unindexed bucket objects by `keys` (indexed keys are protected) |

## Database Tables & Migrations

Migration file: `src/migrations.ts` (`0001_init_media.sql`, `0002_media_blurhash.sql`). All three `ownedTables` are automatically dropped on plugin Purge.

### `media_assets`

| Column | Type & Constraints | Description |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Asset ID |
| `key` | `TEXT NOT NULL` (unique index `media_assets_key_unique`) | Storage key (e.g. `uploads/2026/12/<uuid>.webp`) |
| `url` | `TEXT NOT NULL` (index `media_assets_url_idx`) | Public or `/blob/` URL |
| `mime_type` / `size_bytes` | `TEXT NOT NULL` / `INTEGER NOT NULL` | MIME type and byte size |
| `width` / `height` | `INTEGER` | Source dimensions in pixels |
| `blurhash` | `TEXT DEFAULT '' NOT NULL` | Image BlurHash placeholder string (controlled globally by `site.blurhash_enabled`) |
| `storage_backend` | `TEXT NOT NULL` | `r2` or `s3` |
| `uploader_id` | `INTEGER REFERENCES users(id) ON DELETE SET NULL` | Uploader user ID |
| `created_at` | `TEXT NOT NULL` | Creation timestamp |

### `media_variants`

| Column | Type & Constraints | Description |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Variant ID |
| `asset_id` | `INTEGER NOT NULL REFERENCES media_assets(id) ON DELETE CASCADE` | Parent asset ID |
| `preset` | `TEXT NOT NULL` (unique with `asset_id`) | Variant preset identifier |
| `width` / `height` / `size_bytes` | `INTEGER NOT NULL` | Variant dimensions and byte size |
| `key` / `url` / `mime_type` | `TEXT NOT NULL` | Variant storage key, public URL, and MIME type |

### `media_references`

| Column | Type & Constraints | Description |
| :--- | :--- | :--- |
| `media_key` | `TEXT NOT NULL` | Referenced storage key |
| `ref_kind` | `TEXT NOT NULL` | Referrer kind (`entry`, `moment`, `comment`, `friend`, etc.) |
| `ref_id` | `INTEGER NOT NULL DEFAULT 0` | Referrer row ID (composite PK `(media_key, ref_kind, ref_id)`) |
| `ref_label` | `TEXT NOT NULL DEFAULT ''` | Human-readable label (title or `#id`) |

Index: `media_references_ref_idx (ref_kind, ref_id)`.

## SSR & Admin Extensions

- **SSR (`src/ssr.tsx`)**:
  - Provides `ssrMedia` (`{ fetchVariants(db, urls) }`) for other SSR plugins (`tags`, `moments`, `friends`).
  - Hooks into `ssr.extendPageBatch("entries", ...)` and `ssr.extendPageBatch("entry", ...)` to populate `state.variantsByUrl`.
- **Admin (`src/admin.ts`)**:
  - Registers `/media` route and `media` nav item (`section: "content", order: 50`).
  - Injects `media-storage` (`StorageSettingsSection.vue`, `order: 10`) into `settings:sections`.
  - Provides Admin DI service `media` (`{ ImagePickerDialog: ArticleImagePickerDialog }`).

## Extension Points & Code Examples

### Server Cross-Plugin Events

| Event | Dispatch | Payload | Behavior / Return |
| :--- | :--- | :--- | :--- |
| `media:sync-references` | `emit.parallel` | `{ db, refKind, refId, refLabel, texts }` | Extracts referenced keys from `texts` and syncs `media_references` (pass `[]` on delete) |
| `media:store-image` | `emit.bail` | `{ context, file, uploaderId, options? }` | Validates and stores an image into R2/S3, returning `{ asset, insertStmt }` or asset DTO |
| `media:extract-keys` | `emit.bail` | `{ texts }` | Returns `string[]` of referenced storage keys found in `texts` |
| `media:start-url-rewrite` | `emit.bail` | `{ db, env, opts: { targetHost, oldHosts?, siteOrigin? } }` | Starts a Queue-backed URL host rewrite job |

### Example 1: Sync media references from a custom plugin

```ts
await ctx.emit.parallel("media:sync-references" as never, {
  db: c.get("rawDb"),
  refKind: "portfolio",
  refId: project.id,
  refLabel: project.title,
  texts: [project.coverUrl, project.bodyMd],
} as never);
```

### Example 2: Optionally consume `media.ImagePickerDialog` in Admin

```ts
import { shallowRef } from "vue";
import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";

export const pickerComponent = shallowRef<unknown>(null);

export default defineAdminPlugin({
  id: "portfolio",
  inject: { required: ["admin"], optional: ["media"] },
  apply(ctx) {
    ctx.inject(["media"], (mediaCtx) => {
      pickerComponent.value = mediaCtx.require("media").ImagePickerDialog;
      mediaCtx.onDispose(() => {
        pickerComponent.value = null;
      });
    });
  },
});
```

### Example 3: Resolve responsive image variants in an SSR plugin

```ts
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";

export default defineSsrPlugin({
  id: "gallery",
  inject: { required: ["ssr"], optional: ["ssrMedia"] },
  apply(ctx) {
    const ssrMedia = ctx.service("ssrMedia");
    // Inside your SSR page load():
    // const variants = ssrMedia ? await ssrMedia.fetchVariants(db, imageUrls) : new Map();
  },
});
```
