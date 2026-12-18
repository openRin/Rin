# Static Page Cache

When you connect a custom domain, you can enable Static Page Cache, which pre-renders public pages as static HTML in Cloudflare R2 for static-site speed with near-zero Worker CPU and D1 reads.

## How It Works

With Static Page Cache enabled, pre-rendered public pages (posts, archives, RSS/Atom/JSON feeds, and `/sitemap.xml`) are stored as static files in an R2 bucket (`SITE_BUCKET`) behind Cloudflare CDN, while frontend bundles (`/assets/*`, `/fonts/*`) and Admin (`/admin/*`) are served directly by Cloudflare's free, unlimited **Workers Static Assets (`ASSETS`)** with `Cache-Control: public, max-age=31536000, immutable`, **0 Worker invocations**, and **0 R2 reads**—deploying uploads **0 static asset files** to R2. Visitors read pre-rendered HTML from R2 and static assets from `ASSETS`; only dynamic admin actions, search, comment submissions, `/api/*`, and `/blob/*` invoke the Worker.

Whenever you publish, edit, or delete a post, receive a comment, or update moments/friends, `TASK_QUEUE` automatically runs an **incremental update** for only the affected pages. On each deploy, the deploy hook hashes client assets under `assets/` and `fonts/`: whenever the fingerprint changes, it writes a single-use cryptographic nonce to `SITE_BUCKET` and triggers `POST /api/v1/mirror/deploy-refresh` (zero extra secrets) to refresh cached HTML asynchronously via `TASK_QUEUE`—or skips the rebuild when hashes are unchanged. Site-wide changes—such as switching themes, updating site settings, toggling modules, changing cache policy rules, bulk importing, or rewriting existing media URLs—write `_rin_mirror_dirty.json` and emit `X-Rin-Mirror-Rebuild-Required: 1` instead of triggering repeated full rebuilds. Admin displays a bottom-right floating "Needs refresh" prompt so you can finish all tweaks first and click **Refresh Static Cache** once to run a chunked rebuild (`mirror:render-batch` → `mirror:finalize`) within Cloudflare Free Tier's 10ms CPU limit (with timestamp protection so concurrent edits are never lost).

If a visitor opens a fresh site before the initial cache generation has run, Rin redirects to `/admin/setup`.

## Keeping Site and Media Buckets Separate

> [!WARNING]
> `SITE_BUCKET` serves `text/html` directly on your main site origin. Never store user-uploaded files or attachments in `SITE_BUCKET`, as that would create a same-origin XSS risk.

- `SITE_BUCKET` (bound to your site domain, e.g. `blog.example.com`): stores pre-rendered HTML, feeds, sitemaps, and sync metadata only (frontend static assets and Admin are served directly by Workers Static Assets without duplicating files into R2).
- `MEDIA_BUCKET` (bound to a separate media domain, e.g. `media.example.com`, or served via `/blob/*`): stores uploaded media only; HTML, XML, and SVG uploads are forced to download as attachments.

Rin validates bucket and domain settings at runtime, during `bun run deploy`, and when saving storage settings in Admin so the two buckets cannot be mixed up.

## Enabling and Syncing

1. Follow the [Deploy Guide](./guide/deploy.md) to set `SITE_DOMAIN=blog.example.com` (and optionally `SITE_ORIGIN=https://blog.example.com` when specifying the full origin explicitly) and run a deploy. The deploy script creates the bucket, attaches the custom domain, configures Worker Routes (`/api/*`, `/blob/*`, `/assets/*`, `/fonts/*`, `/admin/*`), and sets up Zone Transform & Cache Rules automatically.
2. After your first deploy or a bulk import, open **Site Settings** in Admin and click **Sync Static Cache** (or call `POST https://blog.example.com/api/v1/admin/mirror/sync`).
3. On subsequent deploys, if client asset hashes change, Rin automatically triggers a background static HTML refresh—no manual asset upload step is needed.

> [!TIP]
> A newly attached R2 custom domain can return `Error 1014` or `InternalError` for the first 1 to 5 minutes while Cloudflare provisions its edge certificate.
