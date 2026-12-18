# Deploy Guide

Rin runs on the Cloudflare Workers, D1, and Queues free tier. You can start on `workers.dev` with no extra configuration, then add one variable later when you are ready to connect a custom domain and enable [Static Page Cache](../r2-mirror.md) (pre-renders public pages as static HTML in Cloudflare R2 for static-site speed with near-zero Worker CPU and D1 reads).

[`openRin/rin-template`](https://github.com/openRin/rin-template) is the **only official installation and deployment method for users**. Your repository stays minimal—just configuration plus `@openrin/preset-blog`—and follows any npm release channel via `RIN_VERSION` without forking or syncing the monorepo source.

> [!NOTE]
> Upgrading from legacy Rin v0 (archived on the `legacy` branch and frozen at `v0.3.2`)? Follow the step-by-step [Migrating from Rin v0.3.x](./migration-v0.md) guide.

## Deploy with the Official Template

### Basic deploy

1. Open [`openRin/rin-template`](https://github.com/openRin/rin-template) and click **Use this template → Create a new repository** to create your blog repository.
2. Create a Cloudflare API token with these four permissions:
   - Account → Workers Scripts → Edit
   - Account → D1 → Edit
   - Account → Queues → Edit
   - Account → Account Settings → Read
3. In your GitHub repository, open **Settings → Secrets and variables → Actions → Secrets** and add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
4. Open the **Actions** tab and run the deploy workflow. It provisions your D1 database (`DB`) and Queue (`TASK_QUEUE`) automatically. When it finishes, copy your actual `https://<worker>.<subdomain>.workers.dev` URL printed at the end of the deploy log (or shown in Cloudflare Dashboard → **Workers & Pages**), verify `https://<worker>.<subdomain>.workers.dev/api/v1/health`, and visit `https://<worker>.<subdomain>.workers.dev/admin/setup` to complete setup.

### Custom domain with Static Page Cache

1. Add five permissions to your Cloudflare API token: Account `Workers R2 Storage: Edit`, plus Zone `Zone: Read`, `Workers Routes: Edit`, `Transform Rules: Edit`, and `Cache Rules: Edit`.
2. Under **Actions → Variables** (not Secrets), add `SITE_DOMAIN=blog.example.com`.
3. Re-run the deploy workflow, verify `https://blog.example.com/api/v1/health`, then sign in at `https://blog.example.com/admin/setup` (or `https://blog.example.com/admin/` once initialized) and click **Sync Static Cache** in the bottom-right prompt. Frontend bundles (`/assets/*`, `/fonts/*`) and Admin (`/admin/*`) are served directly via Cloudflare's free Workers Static Assets (0 Worker requests, 0 R2 asset uploads), and subsequent deploys automatically trigger a background HTML refresh whenever client asset hashes change.

> [!TIP]
> A newly attached R2 custom domain can return `Error 1014` or `InternalError` for 1 to 5 minutes while Cloudflare finishes provisioning the edge certificate.

### Local CLI deploy from your template repository

If you prefer deploying from your machine, clone the repository you created from `openRin/rin-template` and run:

```bash
bun install

# Deploy to workers.dev
bun x wrangler login
bun run deploy

# Deploy with a custom domain and Static Page Cache
export CLOUDFLARE_API_TOKEN=...
export CLOUDFLARE_ACCOUNT_ID=...
SITE_DOMAIN=blog.example.com bun run deploy
```

When a future update includes database migrations, **Site Settings** displays an **Apply Database Migrations** button at the top so you can upgrade with one click.

## Release Channels and Upgrades

Set `RIN_VERSION` under **Actions → Variables** in your template repository—or switch channels and trigger updates directly from **Admin → Modules → Deploy & Updates** once your GitHub App is connected—to track any of the 5 selectable channels or pin an exact semver release:

| `RIN_VERSION` Value | Channel | Best For |
| :--- | :--- | :--- |
| `release` (or `latest`) | Stable release (npm) | Production blogs (default, recommended) |
| `rc` | Release candidate (npm) | Final verification ahead of a stable release |
| `alpha` | Alpha preview (npm) | Early testing of upcoming `release/*` builds |
| `nightly` | Daily snapshot (npm) | Automated daily builds (01:30 UTC; skipped when no non-doc commits landed) |
| `dev` | Source-built development (`main`) | Built directly from `openRin/Rin` and `openRin/sdk` `main` in CI (not published to npm); for contributors and bleeding-edge testing |
| `1.0.0` (example) | Exact semver pin | Fully frozen deployments |

> [!WARNING]
> The `dev` channel builds directly from bleeding-edge `main` commits, is **unstable**, and may contain breaking changes or unfinalized database migrations. It is **not recommended for production**—always export a full `.zip` backup or back up your D1 database before switching to `dev`.

## Media Storage and Optional Bindings

- Required bindings: `DB` (D1 database; `@openrin/cli` defaults new D1 databases to `apac`, override with `D1_LOCATION=wnam|enam|weur|eeur|apac|oc`) and `TASK_QUEUE` (Cloudflare Queue with `max_batch_size: 1`, created automatically by `openrin deploy` when `CLOUDFLARE_API_TOKEN` includes **Account → Queues → Edit**; override queue name with `QUEUE_NAME`).
- Cloudflare R2 (recommended): Bind an R2 bucket named `MEDIA_BUCKET` (keep it separate from `SITE_BUCKET`), then set your media URL (for example `https://media.example.com`) under **Site Settings**. Uploads use signed PUT URLs (`presign` → `PUT` → `complete`).
- S3-compatible storage: Enter your Endpoint, Bucket, and credentials under **Site Settings → Media Storage (R2 / S3)** (uses SigV4 presigned `PUT` URLs).
- Optional bindings: Binding `AI` (Workers AI), `IMAGES`, `RATE_LIMITER`, `ANALYTICS_ENGINE`, or adding a Cron Trigger in the Dashboard enables those features automatically. Subsequent deploys preserve Dashboard-managed bindings.

## Migrating D1 to Another Region

If you previously created your D1 database in an unintended region, use the standalone official **Database Migrator** plugin ([`openRin/plugin-db-migrator`](https://github.com/openRin/plugin-db-migrator), **not installed by default**):

1. Add `openRin/plugin-db-migrator#main` to your `RIN_PLUGINS` build variable (for example under **GitHub Actions → Variables**, separated by newline or comma) and redeploy so the plugin is bundled.
2. Create a new D1 database in your target region (for example `bun x wrangler d1 create rin-apac --location apac`).
3. Bind it to your Worker as a second D1 binding (such as `DB_TARGET`) in **Workers & Pages → Settings → Bindings**.
4. Open **Admin → System → DB Migrator**, select `DB` → `DB_TARGET`, and start the Queue-driven migration (`TASK_QUEUE`).
5. Once verification passes, point the primary `DB` binding in the Cloudflare Dashboard to the new D1 database, remove `DB_TARGET`, and remove `openRin/plugin-db-migrator#main` from `RIN_PLUGINS`.

## Migrating from Legacy Versions

If you are upgrading from Rin v0.3.x (`legacy` branch), update your legacy site to `v0.3.2`, export a `.zip` backup archive, and import it into your fresh template site. See [Migrating from Rin v0.3.x](./migration-v0.md) for the complete guide.
