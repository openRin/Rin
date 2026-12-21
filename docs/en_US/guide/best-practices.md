# Best Practices

This playbook summarizes recommended configurations and day-to-day operational practices for running Rin reliably on the Cloudflare Workers + D1 + Queue free tier.

## Cloudflare Free Tier Optimization

Rin runs out of the box with zero paid bindings. Follow these practices to minimize Worker invocations and CPU time:

1. **Enable Static Page Cache**
   - Once you attach a custom domain via `SITE_DOMAIN`, public posts, archives, RSS feeds, and sitemaps are pre-rendered as static HTML in Cloudflare R2 and served directly through CDN without consuming daily Worker request quotas.
   - Only Admin actions, search queries, comment submissions, and `/api/*` calls hit the Worker.
2. **Create D1 Closest to Your Readers**
   - Automated deployment defaults new D1 databases to `apac`, overridable via `D1_LOCATION=wnam|enam|weur|eeur|apac|oc`.
   - If your database was created in a distant region, migrate it using the standalone official plugin `openRin/plugin-db-migrator#main` (see the [Deploy Guide](./deploy.md)).
3. **Keep Queue Batch Size at 1**
   - Keeping `max_batch_size: 1` on `TASK_QUEUE` ensures static page pre-rendering, AI summaries, and batch translations complete safely within the Cloudflare Free Tier 10ms CPU limit.
4. **Trim Unused Built-in Plugins**
   - If you do not need Moments, Friends, or Insights, set `RIN_BUILTIN_PLUGINS` at build time to bundle only the plugins you use, reducing bundle size and cold-start overhead.
   - AI Summary, Categories, and Post Revisions are disabled by default—enable them under **Admin → Modules** only when you need them.

---

## Caching & Freshness Strategy

Under **Admin → Site Settings → Static Page Cache** (in the **Cache Policy** section on the same page), configure each resource group according to its update pattern:

| Resource Group | Recommended Policy | Rationale |
| :--- | :--- | :--- |
| **HTML Pages** | `no-cache` (default) | Ensures browsers and edge nodes revalidate freshness while serving from R2, so newly published posts or approved comments appear immediately |
| **Feeds & Sitemap** | `public, max-age=300, s-maxage=600` | Short 5–10 minute cache absorbs feed reader polling without delaying updates for long |
| **Static Media** | `public, max-age=31536000, immutable` | Long-term immutable caching for fingerprinted assets and uploaded media |

> [!TIP]
> Site-wide changes (such as bulk imports, theme switches, or cache rule updates) mark the static page cache as needing refresh—click **Refresh Static Cache** once in the bottom-right prompt after finishing all adjustments.

---

## Security & Anti-Spam Checklist

1. **Keep Site and Media Buckets Separate**
   - The static site bucket serves `text/html` on your primary blog domain and must **never** store user-uploaded media or attachments (to prevent XSS).
   - Serve the media bucket from a dedicated media domain (e.g., `media.example.com`), where HTML/XML/SVG files are forced as attachment downloads.
2. **Enable Cloudflare Turnstile**
   - Configure Turnstile keys in **Site Settings → Moderation** to protect both public comment threads and the friend-link application form.
3. **Require Comment Approval When Needed**
   - Enable **Require approval for comments** in **Site Settings → Comments** if you encounter spam, and configure a Webhook or email channel under **Admin → Notifications** for instant moderation alerts.
4. **Use Least-Privilege Access Tokens**
   - Issue `author`-role `rin_pat_*` tokens instead of `admin` tokens for AI writing assistants or automated draft scripts, and revoke unused tokens at `/admin/tokens`.
5. **Keep Regular Backups**
   - Periodically export a full `.zip` archive from **Admin → Import** for disaster recovery or account migration.

---

## Content & Media Workflow Tips

- **Draft in Your Default Locale First**: Finalize and publish in your default locale before running single-entry or **Batch Translate** so you avoid re-translating frequent edits.
- **Control List Visibility**: If not every post is translated into all enabled languages, enable **Show untranslated entries in list** under **Site Settings → Localization** so readers on secondary locales never see empty feeds.
- **Use the Built-in Image Cropper**: Crop site avatars (`1:1` circle, 512px), rounded WebP favicons (`256px`), and post covers directly with the built-in image cropper for consistent aspect ratios and smaller payloads.
- **Clean Up Unused Media Periodically**: After revising drafts or swapping cover images, visit **Admin → Media** (`/admin/media`), filter by **Unused**, and run **Cleanup Unused** to reclaim storage.

---

## Search Engine Indexing

If your site struggles to get indexed by Baidu, Petal Search, or other search engines after going live, the most common cause on Cloudflare is managed `robots.txt` rules rather than Rin's sitemap output:

1. **Inspect Live `/robots.txt`**
   - Open `https://your-domain/robots.txt`. If you see a `# BEGIN Cloudflare Managed content` block containing `Disallow: /` for crawlers such as `Baiduspider` or `PetalBot`, Cloudflare is actively blocking those search engines from crawling your site.
2. **Disable or Adjust Cloudflare Managed `robots.txt`**
   - In the Cloudflare Dashboard, open your domain and go to **AI Crawl Control** (or **Security → Bots**), then disable **Managed `robots.txt`** (or allow the search engine crawlers you want to index your site).
   - Reload `/robots.txt` afterward to verify that the unwanted `Disallow: /` entries are gone.
3. **Verify Sitemap & Resubmit**
   - Open `/sitemap.xml` in a browser (Rin includes `/sitemap.xsl` to render it as a clean readable table) and confirm your post URLs look correct. Single-locale entries automatically omit redundant `<xhtml:link>` tags.
   - Once `/robots.txt` permits crawling, resubmit `https://your-domain/sitemap.xml` in Google Search Console, Bing Webmaster Tools, or Baidu Search Resource Platform.

---

## Troubleshooting Quick Reference

| Symptom | Likely Cause | Resolution |
| :--- | :--- | :--- |
| `Error 1014` or `InternalError` right after binding an R2 custom domain | Cloudflare edge SSL certificate is still provisioning | Normal during initial setup; wait 1–5 minutes and refresh |
| Public site shows stale HTML after publishing | `TASK_QUEUE` is still processing, or the HTML cache policy has a long `max-age` | Verify `TASK_QUEUE` binding; keep HTML policy at `no-cache` and click **Rebuild Static Cache** in **Site Settings** |
| High D1 read/write latency | D1 database was created in a distant region | Install `openRin/plugin-db-migrator#main` and migrate to a closer region (e.g., `apac`); see [Deploy Guide](./deploy.md) |
| AI summary not generated on publish | AI Summary is disabled by default, or no AI provider is configured | Enable AI Summary in **Admin → Modules**, turn on auto-summarize, and verify your `AI` binding or external API settings |
| Media upload fails | Missing media bucket binding or S3 CORS / access host misconfiguration | Check `MEDIA_BUCKET` binding and access domain (e.g., `https://media.example.com`) using a separate domain from your site |
