# R2 Write-Through Mirror

With a custom domain, **R2 Write-Through Mirror** serves all public reads directly from **Cloudflare CDN + R2**—using **0 Worker requests**. Only Admin, search, and writes hit `/api/*`.

---

## Why Enable It?

| Metric | Worker + D1 Only | Traditional CI SSG | R2 Write-Through Mirror |
| :--- | :--- | :--- | :--- |
| **Worker Requests on Reads** | 1 per visit | 0 | **0** (handles high traffic on Free Tier) |
| **Publish / Edit Latency** | Instant | 30–90s CI rebuild | **~20ms incremental write-through** |
| **Delete / Unpublish** | Instant | Stale pages linger | **Instant `R2.delete()`, zero stale pages** |
| **Build Credentials** | Worker + D1 only | Needs DB access in CI | **Zero build-time DB credentials** |

---

## How It Works

- **99.9% Read Traffic**: Visitor → Cloudflare CDN → cache miss rewrites clean URLs to `/index.html` and reads directly from `SITE_BUCKET` (R2).
- **0.1% Write Traffic**: Admin / comments / MCP → `/api/*` Worker writes to D1 → `ctx.waitUntil()` re-renders only affected pages into `SITE_BUCKET` (and `R2.delete()`s removed/unpublished slugs).
- **First-Boot Redirect**: On an empty `SITE_BUCKET`, visiting `/` redirects straight to `/admin/setup`.

---

## Dual-Bucket Isolation (XSS Protection)

> [!WARNING]
> Because `SITE_BUCKET` serves `text/html` on your main origin, **never** store user-uploaded files in the same bucket or on the same domain.

| Binding | Recommended Domain | Purpose & Safety |
| :--- | :--- | :--- |
| **`SITE_BUCKET`** | `blog.example.com` | Rendered HTML, feeds, sitemap, and static assets only |
| **`MEDIA_BUCKET`** | `media.example.com` (or `/blob/*`) | Uploaded media only; HTML/XML/SVG are forced to `attachment` |

Rin enforces this isolation at runtime, during `bun run deploy`, and when saving `s3AccessHost` in Admin.

---

## Setup & Maintenance

- **Enable**: Set `SITE_DOMAIN=blog.example.com` per the [Deploy Guide](./guide/deploy.md) and redeploy—Rin creates the bucket, binds the domain, and configures Zone rules automatically.
- **Full Sync**: After setup or bulk import, click **Sync Mirror Now** in **Admin → Settings** (or call `POST /api/v1/admin/mirror/sync`).
- **Sync Static Assets Only**: `SITE_DOMAIN=blog.example.com bun run mirror:sync-assets`.

> [!TIP]
> A newly bound R2 Custom Domain may return `Error 1014` or `InternalError` for **1–5 minutes** while Cloudflare provisions edge routing and TLS. Refresh once it settles.
