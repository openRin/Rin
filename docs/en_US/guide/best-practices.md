# Best Practices

This playbook summarizes recommended configurations and day-to-day operational practices for running Rin reliably on the Cloudflare Workers + D1 + Queue free tier.

## Cloudflare Free Tier Optimization

Rin runs out of the box with zero paid bindings. Follow these practices to minimize Worker invocations and CPU time:

1. **Enable Static Page Cache (`SITE_BUCKET`)**
   - Once you attach a custom domain via `SITE_DOMAIN`, public posts, archives, RSS feeds, and sitemaps are pre-rendered as static HTML in Cloudflare R2 and served directly through CDN without consuming daily Worker request quotas.
   - Only Admin actions, search queries, comment submissions, and `/api/*` calls hit the Worker.
2. **Create D1 in the Closest Region to Your Readers**
   - Automated deployment defaults new D1 databases to `apac` (`D1_LOCATION=apac`), overridable via `D1_LOCATION=wnam|enam|weur|eeur|apac|oc`.
   - If your database was created in a distant region, migrate it using the standalone official plugin `openRin/plugin-db-migrator#main` (see the [Deploy Guide](./deploy.md)).
3. **Keep Queue Batch Size at `1` (`max_batch_size: 1`)**
   - Keeping `max_batch_size: 1` on `TASK_QUEUE` ensures static page pre-rendering, AI summaries, and batch translations complete safely within the Cloudflare Free Tier 10ms CPU limit.
4. **Trim Unused Built-in Plugins (`RIN_BUILTIN_PLUGINS`)**
   - If you do not need Moments, Friends, or Insights, set `RIN_BUILTIN_PLUGINS` at build time to bundle only the plugins you use, reducing bundle size and cold-start overhead.
   - `ai-summary` is disabled by default; keep it disabled unless you actively use automatic post summaries.

---

## Caching & Freshness Strategy

Under **Admin → Site Settings → Static Page Cache** (in the **Cache Policy** section on the same page), configure each resource group according to its update pattern:

| Resource Group | Recommended Policy | Rationale |
| :--- | :--- | :--- |
| **HTML Pages** (`html`) | `no-cache` (default) | Ensures browsers and edge nodes revalidate freshness while serving from R2, so newly published posts or approved comments appear immediately |
| **Feeds & Sitemap** (`feeds`) | `public, max-age=300, s-maxage=600` | Short 5–10 minute cache absorbs feed reader polling without delaying updates for long |
| **Static Media** (`media`) | `public, max-age=31536000, immutable` | Long-term immutable caching for fingerprinted assets and uploaded media |

> [!TIP]
> Site-wide changes (such as bulk imports, theme switches, or cache rule updates) mark the static page cache as needing refresh—click **Refresh Static Cache** once in the bottom-right prompt after finishing all adjustments.

---

## Security & Anti-Spam Checklist

1. **Maintain Strict Two-Bucket Isolation (`SITE_BUCKET` vs `MEDIA_BUCKET`)**
   - `SITE_BUCKET` serves `text/html` on your primary blog domain and must **never** store user-uploaded media or attachments (to prevent XSS).
   - `MEDIA_BUCKET` should be served from a dedicated media domain (e.g., `media.example.com`), where HTML/XML/SVG files are forced as attachment downloads.
2. **Enable Cloudflare Turnstile**
   - Configure Turnstile `Site Key` and `Secret Key` in **Site Settings → Moderation** to protect both public comment threads and the friend-link application form.
3. **Require Comment Approval When Needed**
   - Enable **Require approval** (`comments.requireApproval`) in **Site Settings → Comments** if you encounter spam, and configure a Webhook or email channel under **Admin → Notifications** for instant moderation alerts.
4. **Use Least-Privilege API / MCP Tokens**
   - Issue `author`-role `rin_pat_*` tokens instead of `admin` tokens for AI writing assistants or automated draft scripts, and revoke unused tokens at `/admin/tokens`.
5. **Keep Regular `.zip` Backups**
   - Periodically export a full `.zip` archive from **Admin → Import** for disaster recovery or account migration.

---

## Content & Media Workflow Tips

- **Draft in Your Default Locale First**: Finalize and publish in `defaultLocale` before running single-entry or **Batch Translate** in **Entries** so you avoid re-translating frequent edits.
- **Control List Visibility**: If not every post is translated into all enabled languages, enable **Show untranslated entries in list** (`showUntranslatedInList`) under **Site Settings → Localization** so readers on secondary locales never see empty feeds.
- **Use the Unified Image Cropper**: Crop site avatars (`1:1` circle, 512px), rounded WebP favicons (`256px`), and post covers directly inside `RinImageUpload` for consistent aspect ratios and smaller payloads.
- **Clean Up Unused Media Periodically**: After revising drafts or swapping cover images, visit **Admin → Media** (`/admin/media`), filter by **Unused**, and run **Cleanup Unused** to reclaim storage.

---

## Troubleshooting Quick Reference

| Symptom | Likely Cause | Resolution |
| :--- | :--- | :--- |
| `Error 1014` or `InternalError` right after binding an R2 custom domain | Cloudflare edge SSL certificate is still provisioning | Normal during initial setup; wait 1–5 minutes and refresh |
| Public site shows stale HTML after publishing | `TASK_QUEUE` is still processing, or `html` cache policy has a long `max-age` | Verify `TASK_QUEUE` binding; keep `html` policy at `no-cache` and click **Rebuild Static Cache** in **Site Settings** |
| High D1 read/write latency | D1 database was created in a distant region | Install `openRin/plugin-db-migrator#main` and migrate to a closer region (e.g., `apac`); see [Deploy Guide](./deploy.md) |
| AI summary not generated on publish | `ai-summary` is disabled by default, or no AI provider is configured | Enable `ai-summary` in **Admin → Modules**, turn on `autoSummarizeOnPublish`, and verify `AI` binding or external API settings |
| Media upload fails | Missing `MEDIA_BUCKET` binding or S3 CORS / access host misconfiguration | Check `MEDIA_BUCKET` binding and `s3AccessHost` (e.g., `https://media.example.com`) using a separate domain from `SITE_BUCKET` |
