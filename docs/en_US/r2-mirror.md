# R2 Write-Through Mirror

**R2 Write-Through Mirror** is Rin's zero-Worker-request read architecture for the Cloudflare Free Tier: public read traffic is served straight from **Cloudflare CDN + R2** (**0 Worker requests**), while only Admin, search, and mutations hit the Worker on `/api/*`.

---

## Why Use It

| Dimension | Standard Worker + D1 SSR | Hybrid SSG (CI Prerender) | R2 Write-Through Mirror |
| :--- | :--- | :--- | :--- |
| **Worker Requests on Reads** | 1 per request (even cache hits) | 0 | **0** (scales to millions of PV/day on Free Tier) |
| **Publish / Edit Latency** | Instant | 30–90s CI rebuild wait | **~20ms live write-through** |
| **Delete / Unpublish** | Instant | Stale static pages until rebuild | **Instant `R2.delete()`, zero static zombies** |
| **TTFB & D1 Load** | Enters Worker isolate | Edge static, 0 D1 reads | **Edge static, 0 cold starts, 0 D1 reads** |
| **CI Coupling** | Worker + D1 only | Build requires remote D1 access | **Zero build-time D1 credentials** |

---

## How It Works

```text
Read Path (99.9% of traffic · 0 Worker requests):
  Visitor / Crawler / RSS ──▶ Cloudflare CDN (Cache Rule)
                                 ├─ HIT  ──▶ Served from CDN (0 R2 Class B)
                                 └─ MISS ──▶ Transform Rule (/index.html) ──▶ SITE_BUCKET (R2)

Write Path (0.1% of traffic · Worker mounted on /api/* only):
  Admin / Comments / MCP ──▶ blog.example.com/api/* ──▶ Rin Worker ──▶ D1 Write
                                                           └─ ctx.waitUntil() incremental sync:
                                                                ├─ Re-render affected pages -> SITE_BUCKET.put()
                                                                ├─ Delete / Unpublish / Rename -> SITE_BUCKET.delete()
                                                                └─ Update _rin_mirror_manifest.json (+ optional Zone Purge)
```

1. **Free-Plan URL Rewrites & Caching**: Deploy automatically provisions 3 regex-free Transform Rules (Admin SPA fallback, trailing `/` to `index.html`, and clean URLs like `/post/hello` to `/post/hello/index.html`) plus 1 Cache Rule respecting origin `Cache-Control`.
2. **Incremental Write-Through (`apps/web/src/lib/r2-mirror.ts`)**:
   - **Entry create/update/delete**: Re-renders only that entry (across enabled locales), home/pagination, archive, tags, feeds, and `sitemap.xml`; deleted, unpublished, or renamed slugs are removed immediately via `_rin_mirror_manifest.json` tracking.
   - **Comment moderation/deletion**: Refreshes only the parent entry's HTML.
   - **Moments / Friends / Settings**: Refreshes only the affected scope; non-public mutations (media uploads, analytics beacons) are skipped.
3. **Bootstrap Redirect**: On first deploy when `SITE_BUCKET` has no `index.html` yet, deploy seeds a lightweight redirect to `/admin/setup` so visiting the root domain opens setup directly.

---

## Dual-Bucket Isolation (XSS Protection)

Because `SITE_BUCKET` serves `text/html; charset=utf-8` directly on your primary domain, user-uploaded media must never share the same bucket or origin. Rin enforces isolation at four layers:

| Role | Binding | Origin | Policy |
| :--- | :--- | :--- | :--- |
| **Static Mirror** | `SITE_BUCKET` | `blog.example.com` | Server-rendered HTML, feeds, sitemap, and built client assets only |
| **Media Storage** | `MEDIA_BUCKET` | `media.example.com` (or `/blob/*`) | User uploads only; HTML/XML downgraded to `attachment`, SVG forced to `attachment` |

- **Runtime**: `resolveMirrorBucket` and `resolveR2Bucket` are mutually exclusive and refuse to run if both resolve to the same bucket reference.
- **Deploy**: `assertDistinctMirrorBucket` aborts `bun run deploy` if `SITE_BUCKET` shares a bucket name with any media R2 binding.
- **Admin Settings**: Saving `s3AccessHost` with the same origin as `SITE_ORIGIN` while `SITE_BUCKET` is active is rejected with `400`.

---

## Enabling & Maintenance

- **Setup**: Set `SITE_DOMAIN=blog.example.com` and run `bun run deploy` as shown in the [Deploy Guide](./guide/deploy.md).
- **Initial & full rebuild**: After initial setup or bulk imports, click **Sync Mirror Now** / **Rebuild Mirror** in **Admin → Dashboard** or **Admin → Settings** (automation can also call `POST /api/v1/admin/mirror/sync`).
- **Initial domain warmup**: Newly attached R2 Custom Domains may briefly return `Error 1014` or `InternalError` for **1–5 minutes** while Cloudflare initializes edge routing and SSL across PoPs; wait briefly and refresh.
- **Sync static assets only**: `SITE_DOMAIN=blog.example.com bun run mirror:sync-assets`.
