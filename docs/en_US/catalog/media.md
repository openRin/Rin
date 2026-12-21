# Media Library

`media` manages image and file uploads, object storage configuration, responsive image compression, BlurHash placeholders, and site-wide reference protection.

**Plugin ID**: `media` · **Default**: Yes · **Admin Entry**: Media · **Optional Bindings**: `r2`, `images`, `TASK_QUEUE`

- **R2 auto-detection + S3 compatibility**: Detects bound R2 buckets automatically and supports any S3-compatible endpoint.
- **Presigned direct upload & SVG sanitization**: Two-step presign/complete avoids buffering large files in Workers; SVGs are sanitized via `sanitizeSvg` (`@openrin/markdown/edge`).
- **Responsive variants & BlurHash**: Uses Cloudflare Images + Queue when bound, with browser-side compression and BlurHash backfill fallbacks.
- **Live reference protection**: Protects media used in entries, moments, comments, site avatar/favicon, footer HTML, friend notices, and friend avatars (`media-live-refs.ts`).
- **URL rewrite & orphan cleanup**: Rewrites stored media hosts in bulk and scans buckets for unindexed objects.

![Admin Media Library](/screenshots/admin-media.webp)

## Storage Setup, CORS & Maintenance

1. **Public media host (recommended)**: Open **Admin → Settings → Storage**.
   - Setting `s3AccessHost` produces URLs like `https://media.example.com/uploads/2026/12/<uuid>.webp`.
   - Without it, media falls back to the Worker proxy route `https://blog.example.com/blob/...`.
   - When Static Page Cache (`SITE_BUCKET`) is enabled, `s3AccessHost` must use a different Origin from the site itself.
2. **Direct-upload CORS**: For R2/S3 presigned uploads (`s3-presigned`), allow your Admin origin in bucket CORS:
   - `AllowedOrigin`: `https://blog.example.com`
   - `AllowedMethods`: `PUT`, `GET`, `HEAD`
3. **Compression & BlurHash backfill**: Run batch compression or BlurHash generation from the **Media** toolbar (uses Queue when `images` + `TASK_QUEUE` are bound, or runs safely step-by-step in the browser).
4. **Safe cleanup**: **Cleanup Unused** removes only assets with zero indexed *and* live references—site branding, footer HTML, friend notices, and friend avatars are automatically protected.

<details>
<summary>Developer Reference (API, MCP, Services & Migrations)</summary>

### Capabilities, Queues & Services

- `ownedTables`: `["media_assets", "media_variants", "media_references"]`
- Queue tasks: `media-compress`, `media:backfill-refs`, `media:rewrite-urls`
- SSR DI service `ssrMedia`: `fetchVariants(db, urls)`, `fetchBlurHashes(db, urls)`, `fetchMediaMetadata(db, urls)`; populates `variantsByUrl` and `blurhashByUrl` in `entries`/`entry` page batches
- Admin DI service `media`: `{ ImagePickerDialog }` for reuse by other admin plugins
- Settings section: `id: "storage"` (`storage.s3`, `s3SecretAccessKey` masked)

### HTTP API

| Method | Path | Auth / Permission | Description |
| :--- | :--- | :--- | :--- |
| `PUT` | `/api/v1/admin/media/signed-put/:token` | Signed token (600s TTL) | Streams upload into storage (sanitizes SVGs) |
| `GET` | `/api/v1/admin/media` | `media:upload` | Paginated assets, reference counts, and variants |
| `POST` | `/api/v1/admin/media/upload` | `media:upload` | Upload via `multipart/form-data` or JSON (`sourceUrl` / `dataBase64`) |
| `POST` | `/api/v1/admin/media/:id/variants` | Uploader or admin | Attach browser-generated variants |
| `POST` | `/api/v1/admin/media/presign` / `/complete` | `media:upload` | Two-step presigned direct upload & `HEAD` finalization |
| `POST` | `/api/v1/admin/media/batch` | `media:upload` | Bulk delete (blocked during active compression) |
| `POST` | `/api/v1/admin/media/cleanup-unused` | `media:upload` | Delete assets with `referenceCount === 0` and no live references |
| `DELETE` | `/api/v1/admin/media/:id` | Uploader or admin | Delete a single asset and its variants |
| `GET` / `POST` | `/api/v1/admin/media/unexpected`, `/delete` | Admin | Scan and remove unindexed bucket objects (up to 1000 per scan) |
| `GET` / `POST` | `/api/v1/admin/media/compress-batch*` | `media:upload` | Start and poll batch compression |
| `GET` / `POST` | `/api/v1/admin/media/blurhash-missing`, `/blurhash-batch` | `media:upload` | List bitmaps missing BlurHash and save batches (max 50/req) |
| `GET` / `POST` | `/api/v1/admin/media/rewrite-urls` | `site:manage` | Check or start bulk media host rewrite |

### MCP Tools

| Tool | Mutating | Permission | Description |
| :--- | :---: | :--- | :--- |
| `list_media` | No | `media:upload` | Paginated list with `referenceCount` |
| `upload_media` | Yes | `media:upload` | Upload via `sourceUrl` or `dataBase64` |
| `delete_media` | Yes | `media:upload` | Delete by `id` or `ids` |
| `list_unexpected_media` | No | `site:manage` | Scan unindexed bucket keys |
| `delete_unexpected_media` | Yes | `site:manage` | Remove unindexed keys (indexed keys protected) |

### Cross-Plugin Events

| Event | Mode | Payload | Purpose |
| :--- | :--- | :--- | :--- |
| `media:sync-references` | `parallel` | `{ db, refKind, refId, refLabel, texts }` | Extract media keys from text and sync `media_references` |
| `media:store-image` | `bail` | `{ context, file, uploaderId, options? }` | Validate and store image, returning asset DTO or `{ asset, insertStmt }` |
| `media:extract-keys` | `bail` | `{ texts }` | Extract storage keys as `string[]` |
| `media:start-url-rewrite` | `bail` | `{ db, env, opts }` | Start bulk media URL rewrite job |

### Migrations (`src/migrations.ts`)

- `0001_init_media.sql`: Creates `media_assets`, `media_variants`, `media_references`.
- `0002_media_blurhash.sql`: Adds `blurhash` column to `media_assets`.
- `0003_media_perf_indexes.sql`: Adds `media_assets_url_meta_idx`, `media_variants_key_idx`, partial index `media_assets_missing_blurhash_idx`, and view `v_media_url_metadata` for single-query metadata + variant hydration.

</details>
