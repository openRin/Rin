# Migrating from Rin v0.3.x

If you are running a legacy Rin v0 blog (archived on the `legacy` branch and frozen at `v0.3.2`), you can migrate cleanly to Rin v1 using the built-in archive export and import flow. Migration runs on a brand-new Worker and D1 database, leaving your live v0 site untouched until you switch domains.

## Prerequisites

1. **Upgrade your legacy site to `v0.3.2`**: [`v0.3.2`](https://github.com/openRin/Rin/releases/tag/v0.3.2) is the final archival release on `legacy` and includes `rin-export-v2` `.zip` export built for Rin v1. If you are on an earlier build, sync to `v0.3.2` and deploy once before exporting.
2. **Record existing settings**: Note your custom domain, media storage settings (R2 or S3), and third-party credentials (such as GitHub OAuth, Turnstile, or notification webhooks).
3. **Plan fresh resource names**: Choose a new Worker name, D1 database name, and Queue name for Rin v1 so nothing collides with your legacy deployment.

## Export Your Backup

1. Sign in to your `v0.3.2` Rin admin panel.
2. Open **Admin Settings** and export a full `.zip` backup archive (`rin-export-v2` format).
3. Download the generated `.zip` file and keep a local copy.

> [!TIP]
> Keep your legacy v0 Worker, D1 database, and R2 buckets intact until your new Rin v1 site is fully verified on your domain. This gives you an instant zero-risk fallback.

## Deploy a Fresh Rin v1 Site

Use the guided wizard in [Quick Start](./quick-start.md) to deploy a fresh Rin v1 site from [`openRin/rin-template`](https://github.com/openRin/rin-template) (defaults to the stable `release` channel). Be sure to use fresh Worker, D1, and Queue names distinct from your legacy site; see the [Deploy Guide](./deploy.md) for token permissions and optional Static Page Cache setup.

## Initialize and Import

1. Copy your new Rin v1 Worker URL (`https://<worker>.<subdomain>.workers.dev`) from the deploy log (or Cloudflare Dashboard → **Workers & Pages**), open `/admin/setup`, and finish the Setup Wizard.
2. If your backup contains embedded images and you want them uploaded automatically, configure media storage first (bind `MEDIA_BUCKET` or enter R2/S3 credentials under **Site Settings → Media Storage**).
3. Open **Admin → Importer** (`/admin/import`) and switch to the **Rin Backup (.zip)** tab.
4. Select the target locale and content scopes, upload your `v0.3.2` `.zip` archive, and click **Run Import**.

The importer supports `rin-export-v2` (plus legacy `rin-export-v1`) and restores:

- **Posts & Pages**: Titles, Markdown content, summaries, slugs, aliases, timestamps, draft/pinned flags, and legacy page paths.
- **Tags**: Extracts and links tags from imported entries.
- **Bundled Images & Media**: Uploads embedded archive images into your v1 media storage and rewrites links inside posts and covers.
- **Moments, Friends & Comments**: Restores short notes, blogroll entries, and nested comment threads.

When finished, a summary reports imported items and skipped duplicates. Re-running an import safely skips anything that already exists.

## Post-Migration Checklist

1. **Verify content and URLs**: Browse your home page, post detail pages, tags, archive, moments, friends, and search results to confirm rendering, media, and permalink compatibility.
2. **Review timezone and navigation**: Confirm your **Site Timezone** and customize the **Navigation Menu** under **Site Settings**.
3. **Confirm your release channel**: Check `RIN_VERSION` in **Actions → Variables** (`release` is recommended for production).
4. **Cut over your custom domain**: Detach your custom domain from the legacy v0 Worker and attach it to your new Rin v1 site. To enable [Static Page Cache](../r2-mirror.md), set `SITE_DOMAIN=blog.example.com`, redeploy, and click **Sync Static Cache**.
5. **Update third-party callbacks and endpoints**:
   - **GitHub OAuth App**: Set **Authorization callback URL** to `https://blog.example.com/api/v1/auth/oauth/github/callback`.
   - **Cloudflare Turnstile**: Confirm `blog.example.com` is listed in allowed hostnames.
   - **AI Clients / MCP**: Point your client to `https://blog.example.com/api/mcp` with a `rin_pat_*` token from your new site.
6. **Retire legacy resources**: Once your custom domain runs smoothly on v1, archive or remove the old v0 Worker and database.

## Key Differences

| Area | Rin v0.3.x (`legacy`) | Rin v1 (`main`) |
| :--- | :--- | :--- |
| Official Deployment | Fork monorepo and merge upstream commits | Thin `openRin/rin-template` repository |
| Upgrades | Manual git merges from upstream | Set `RIN_VERSION` to `release` or `nightly` (legacy `rc`/`alpha` alias `release`) |
| Rendering Architecture | Primarily client-side SPA | Edge SSR, lightweight islands, and optional Static Page Cache |
| Background Jobs | In-request async execution | Cloudflare Queues (Free Tier 10ms CPU friendly) |
| Extensibility | Monolithic built-in features | Plugin micro-kernel with independent themes and extensions |
| Backup Format | Legacy export (`rin-export-v2` added in `v0.3.2`) | Workers-native streaming ZIP import/export (`rin-export-v2`) |
| Localization & Navigation | Single-locale focused | Built-in multilingual entries, UI localization, and custom menus |
