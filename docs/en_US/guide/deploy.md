# Deploy Guide

Rin runs on the Cloudflare Workers and D1 free tier. You can start on `workers.dev` with no extra configuration, then add one variable later when you are ready to connect a custom domain and enable the [R2 Write-Through Mirror](../r2-mirror.md).

## Option 1: Fork + GitHub Actions (Recommended)

### Basic deploy

1. Fork [openRin/Rin](https://github.com/openRin/Rin) and uncheck **Copy the `main` branch only** so the `next` branch is included.
2. Create a Cloudflare API token with these three permissions:
   - Account → Workers Scripts → Edit
   - Account → D1 → Edit
   - Account → Account Settings → Read
3. In your GitHub repository, open **Settings → Secrets and variables → Actions → Secrets** and add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
4. Open the **Actions** tab and run **Deploy to Cloudflare Workers** on the `next` branch. When it finishes, visit `https://<your-worker>.workers.dev/admin/setup`.

### Custom domain with R2 mirror

1. Add five permissions to your Cloudflare API token: Account `Workers R2 Storage: Edit`, plus Zone `Zone: Read`, `Workers Routes: Edit`, `Transform Rules: Edit`, and `Cache Rules: Edit`.
2. Under **Actions → Variables** (not Secrets), add `SITE_DOMAIN=blog.example.com`.
3. Re-run the deploy workflow, then sign in to Admin and click **Sync Mirror Now** in the bottom-right prompt.

> [!TIP]
> A newly attached R2 custom domain can return `Error 1014` or `InternalError` for 1 to 5 minutes while Cloudflare finishes provisioning the edge certificate.

## Option 2: Cloudflare Workers Git Integration

1. In the Cloudflare Dashboard, go to **Workers & Pages → Create → Import a repository**, select your fork, and set the production branch to `next`.
2. Set the build command to `bun run build` and the deploy command to `bun run deploy`.
3. Under **Settings → Bindings**, bind a D1 database with the variable name `DB` and a Cloudflare Queue with the variable name `TASK_QUEUE` (`max_batch_size: 1`, `max_batch_timeout: 5`).
4. After the first deploy, visit `/admin/setup`. To enable the R2 mirror later, add `SITE_DOMAIN=blog.example.com` and `CLOUDFLARE_API_TOKEN` to the environment variables.

When a future update includes database migrations, **Site Settings** displays an **Apply Database Migrations** button at the top so you can upgrade with one click.

## Option 3: Local CLI Deploy

```bash
bun install

# Deploy to workers.dev
bun x wrangler login
bun run deploy

# Deploy with a custom domain and R2 mirror
export CLOUDFLARE_API_TOKEN=...
export CLOUDFLARE_ACCOUNT_ID=...
SITE_DOMAIN=blog.example.com bun run deploy
```

## Thin Template & Release Channels

Instead of forking the full monorepo, you can deploy from a minimal thin template repository that depends solely on `@openrin/preset-blog`:

1. Declare `@openrin/preset-blog` in `package.json` and export `defineBlogAppConfig()` from `rin.config.ts`.
2. Set the `RIN_VERSION` variable under **Actions → Variables** to pick a release channel or pin an exact version without merging upstream commits:

| `RIN_VERSION` Value | Channel | Best For |
| :--- | :--- | :--- |
| `release` (or `latest`) | Stable release | Production blogs (recommended) |
| `beta` | Beta / RC | Testing upcoming stable releases |
| `alpha` | Alpha preview | Early feature previews |
| `nightly` | Daily snapshot | Automated daily builds (01:30 UTC) |
| `dev` | Commit snapshot | Every commit pushed to `next` |
| `1.0.1-alpha25` | Exact semver pin | Fully frozen deployments |

3. Run `openrin build` and `openrin deploy` locally or in CI to build, provision D1/Queue, and sync the R2 mirror.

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

## Migrating from Rin v0

1. Export a `.zip` backup from your Rin v0 (`main` branch) admin panel.
2. In your new site, go to **Admin → Import → Rin Backup (.zip)** and upload the archive.
