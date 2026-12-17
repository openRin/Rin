# R2 Write-Through Mirror

When you connect a custom domain, you can enable the R2 Write-Through Mirror so public pages are served directly from Cloudflare CDN and R2 without using Worker requests.

## How It Works

With the mirror enabled, rendered public pages (posts, archives, feeds, and `/sitemap.xml`) are stored as static files in an R2 bucket (`SITE_BUCKET`) behind Cloudflare CDN. Visitors read those static files directly; only admin actions, search, comment submissions, and `/api/*` requests hit the Worker.

Whenever you publish, edit, or delete a post, or when a new comment arrives, `TASK_QUEUE` re-renders only the affected pages and updates or removes the files in `SITE_BUCKET` automatically. Full mirror syncs are chunked across Queue batches (`mirror:render-batch` → `mirror:finalize`) so large sites stay well within Cloudflare Free Tier's 10ms CPU limit.

If a visitor opens a fresh site before the initial sync has run, Rin redirects to `/admin/setup`.

## Keeping Site and Media Buckets Separate

> [!WARNING]
> `SITE_BUCKET` serves `text/html` directly on your main site origin. Never store user-uploaded files or attachments in `SITE_BUCKET`, as that would create a same-origin XSS risk.

- `SITE_BUCKET` (bound to your site domain, e.g. `blog.example.com`): stores rendered HTML, feeds, sitemaps, and frontend static assets only.
- `MEDIA_BUCKET` (bound to a separate media domain, e.g. `media.example.com`, or served via `/blob/*`): stores uploaded media only; HTML, XML, and SVG uploads are forced to download as attachments.

Rin validates bucket and domain settings at runtime, during `bun run deploy`, and when saving storage settings in Admin so the two buckets cannot be mixed up.

## Enabling and Syncing

1. Follow the [Deploy Guide](./guide/deploy.md) to set `SITE_DOMAIN=blog.example.com` and run a deploy. The deploy script creates the bucket, attaches the custom domain, and configures the CDN rules automatically.
2. After your first deploy or a bulk import, open **Site Settings** in Admin and click **Sync Mirror Now** (or call `POST /api/v1/admin/mirror/sync`).
3. To sync only frontend static assets, run `SITE_DOMAIN=blog.example.com bun run mirror:sync-assets`.

> [!TIP]
> A newly attached R2 custom domain can return `Error 1014` or `InternalError` for the first 1 to 5 minutes while Cloudflare provisions its edge certificate.
