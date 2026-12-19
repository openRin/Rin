# Static Page Cache

With a custom domain connected, Static Page Cache pre-renders your public pages as static HTML in Cloudflare R2—delivering static-site speed, near-zero D1 reads, and zero Worker invocations for public browsing.

## CDN Hit vs Worker

| Request Type | Delivery Path | Worker Requests |
| :--- | :--- | :---: |
| Public posts, home, archives, feeds, `sitemap.xml` | Cloudflare CDN → `SITE_BUCKET` (R2) | **0** |
| Frontend bundles (`/assets/*`, `/fonts/*`) & Admin static files (`/admin/*`) | Workers Static Assets (`ASSETS`, `immutable`) | **0** |
| Admin actions, search, comment submits, `/api/*`, `/blob/*` | `@openrin/web-host` Worker | On demand |

> [!NOTE]
> Frontend assets and Admin static files are served directly by Cloudflare's free Workers Static Assets without duplicating files into R2. Visiting a brand-new site before initial cache generation redirects to `/admin/setup`.

## Incremental Auto-Sync vs Manual Full Rebuild

| Event | Strategy | Notes |
| :--- | :--- | :--- |
| Publish, edit, or delete a post | Incremental auto-sync | Queue re-renders only affected pages and feeds |
| New comment, moment, or friend-link update | Incremental auto-sync | Runs silently in the background |
| Redeploy with changed asset hashes | Automatic background refresh | Skipped automatically when asset hashes are unchanged |
| Theme switch, site settings, module toggle, cache policy, bulk import | Deferred ("Needs refresh" prompt) | Avoids repeated rebuilds; click **Refresh Static Cache** once after finishing edits |

## Keeping Site and Media Buckets Separate

> [!WARNING]
> `SITE_BUCKET` serves `text/html` directly on your main site origin. **Never** store user-uploaded files or attachments in `SITE_BUCKET`, or you risk same-origin XSS.

- **`SITE_BUCKET`** (attached to your main domain, e.g. `blog.example.com`): stores pre-rendered HTML, feeds, sitemaps, and sync metadata only.
- **`MEDIA_BUCKET`** (attached to a dedicated media domain, e.g. `media.example.com`, or served via `/blob/*`): stores uploaded media only; HTML, XML, and SVG uploads are forced to download as attachments.

Rin checks bucket and domain separation at runtime, during deploy, and when saving storage settings in Admin so the two roles cannot collide.

## Enabling and Syncing

1. Follow the [Deploy Guide](./guide/deploy.md) to set `SITE_DOMAIN=blog.example.com` (optionally `SITE_ORIGIN=https://blog.example.com`) under **Actions → Variables** and deploy.
2. After initial setup or a bulk import, open **Site Settings → Static Page Cache** and click **Sync Static Cache** (or call `POST /api/v1/admin/mirror/sync`).
3. On future deploys, changed client asset hashes automatically trigger a background HTML refresh—no manual asset upload is needed.

> [!TIP]
> A newly attached R2 custom domain can return `Error 1014` or `InternalError` for the first 1 to 5 minutes while Cloudflare provisions its edge certificate.

For developer internals—including Queue chunking, single-use deploy Nonces, and R2 metadata contracts—see [Blog Plugin Catalog: Static Page Cache](./catalog/r2-mirror.md).
