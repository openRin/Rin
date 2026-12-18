# Migrating from Rin v0.3.x

If you are running a legacy Rin v0 blog (formerly on `main`, now archived on the `legacy` branch and frozen at `v0.3.2`), you can migrate cleanly to Rin v1 using the built-in archive export and import flow. Migration runs against a brand-new Worker and D1 database, leaving your live v0 site completely untouched until you are ready to switch domains.

## Prerequisites

1. **Upgrade your legacy site to `v0.3.2`**: [`v0.3.2`](https://github.com/openRin/Rin/releases/tag/v0.3.2) is the final archival release on the `legacy` branch and includes `rin-export-v2` `.zip` archive export designed for Rin v1. If your site is on an earlier `v0.3.x` build, sync your legacy repository to `v0.3.2` and deploy it once before exporting.
2. **Record site configuration**: Note your custom domain, media storage settings (R2 or S3), and any third-party credentials (such as GitHub OAuth, Turnstile, or notification webhooks) so you can configure them on the new site.
3. **Choose fresh Cloudflare resource names**: Plan a new Worker name, D1 database name, and Queue name for Rin v1 so nothing collides with your existing deployment.

## Export Your Backup

1. Sign in to your `v0.3.2` Rin admin panel.
2. Open **Admin Settings** and export a full `.zip` backup archive (`rin-export-v2` format).
3. Download the generated `.zip` file and keep a local copy.

> [!TIP]
> Keep your legacy v0 Worker, D1 database, and R2 buckets intact until your new Rin v1 site is fully verified and serving traffic on your domain. This gives you an instant zero-risk fallback.

## Deploy a Fresh Rin v1 Site

[`openRin/rin-template`](https://github.com/openRin/rin-template) is the sole official installation and deployment method for Rin v1 users.

1. Open [`openRin/rin-template`](https://github.com/openRin/rin-template) and click **Use this template → Create a new repository** to create your blog repository.
2. Under **Settings → Secrets and variables → Actions → Secrets**, add `CLOUDFLARE_API_TOKEN` (with **Workers Scripts**, **D1**, and **Queues** Edit permissions plus **Account Settings** Read) and `CLOUDFLARE_ACCOUNT_ID`.
3. Optionally set `RIN_VERSION` under **Actions → Variables** (defaults to the stable `release` channel).
4. Run the GitHub Actions deploy workflow. It provisions a fresh D1 database (`DB`) and Queue (`TASK_QUEUE`) and deploys your new Rin v1 site.

See the [Deploy Guide](./deploy.md) for detailed token permissions, media storage bindings, and optional Static Page Cache setup.

## Initialize and Import

1. Copy your new Rin v1 Worker URL (`https://<worker>.<subdomain>.workers.dev`) printed at the end of the GitHub Actions deploy log (or shown in Cloudflare Dashboard → **Workers & Pages**), open `https://<worker>.<subdomain>.workers.dev/admin/setup`, and complete the Setup Wizard to create your admin account and basic site profile.
2. If your backup contains embedded images and you want them uploaded automatically during import, configure your media storage first (either bind `MEDIA_BUCKET` to the Worker or configure R2/S3 credentials under **Site Settings → Media Storage**).
3. Open **Admin → Importer** (`/admin/import`) and switch to the **Rin Backup (.zip)** tab.
4. Choose the target content locale (defaults to your site's primary locale), check the content scopes you want to restore, upload your `.zip` archive from `v0.3.2`, and click **Run Import**.

The importer supports `rin-export-v2` (as well as legacy `rin-export-v1`) and restores:

- **Posts & Pages**: Titles, Markdown content, summaries, slugs, aliases, timestamps, draft/published flags, and legacy page paths.
- **Tags**: Automatically extracts and links tags from imported entries.
- **Relative Images & Media**: Uploads bundled archive images into your v1 media storage and rewrites image URLs inside posts and covers.
- **Moments**: Restores short-form status posts and timestamps.
- **Friends**: Restores blogroll entries, descriptions, and avatars.
- **Comments**: Restores entry comments and nested reply threads.

When the import finishes, the summary card reports imported entries, moments, friends, comments, media files, and skipped duplicates. Re-running an import safely skips items that already exist.

## Post-Migration Checklist

1. **Verify content and URLs**: Browse your home page, post detail pages, tags, archive, moments, friends, and search results to confirm rendering, media loading, and permalink compatibility.
2. **Review timezone and navigation**: In **Site Settings**, set your preferred **Site Timezone** and customize the **Navigation Menu** items and external links.
3. **Confirm your release channel**: Check `RIN_VERSION` in your template repository's **Actions → Variables** (`release` is recommended for production; `rc`, `alpha`, and `nightly` are also available).
4. **Cut over your custom domain**: Detach your custom domain from the legacy v0 Worker and attach it to your new Rin v1 site. If you want [Static Page Cache](../r2-mirror.md), set `SITE_DOMAIN=blog.example.com` in repository Variables, redeploy, and click **Sync Static Cache** in Admin.
5. **Update third-party callbacks and endpoints**: After switching domains, update your external integrations:
   - **GitHub OAuth App**: Update the **Authorization callback URL** to `https://blog.example.com/api/v1/auth/oauth/github/callback` (and Homepage URL to `https://blog.example.com`).
   - **Cloudflare Turnstile**: Confirm `blog.example.com` is listed in your Turnstile widget's allowed hostnames.
   - **AI Clients / MCP**: Point your MCP client to `https://blog.example.com/api/mcp` using a `rin_pat_*` token issued on your new v1 site.
6. **Retire legacy resources**: Once your custom domain has run smoothly on v1, archive or remove the old v0 Worker and database at your convenience.

## Key Differences

| Area | Rin v0.3.x (`legacy`) | Rin v1 (`main`) |
| :--- | :--- | :--- |
| Official Deployment | Fork monorepo and merge upstream commits | Deploy from the thin `openRin/rin-template` repository |
| Upgrades | Manual git merges from upstream | Set `RIN_VERSION` to `release`, `rc`, `alpha`, or `nightly` |
| Rendering Architecture | Primarily client-side SPA | Edge Sync Micro-JSX SSR, zero-Vue Islands, and optional Static Page Cache |
| Background Jobs | In-request async execution | Cloudflare Queues (`TASK_QUEUE`, Free Tier 10ms CPU friendly) |
| Extensibility | Monolithic built-in features | Plugin micro-kernel with independent themes and `RIN_PLUGINS` |
| Backup Format | Legacy export (`rin-export-v2` added in `v0.3.2`) | Workers-native streaming ZIP import/export (`rin-export-v2`) |
| Localization & Navigation | Single-locale focused | Built-in multi-lingual entries, UI localization, and custom navigation menus |
