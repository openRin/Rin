# Deploy Guide

[`openRin/rin-template`](https://github.com/openRin/rin-template) is the **only official installation and deployment method for users**. Your repository stays thin—just config plus `@openrin/preset-blog`—so upgrades follow your chosen release channel without maintaining upstream source code.

> [!TIP]
> For your first deploy, use the interactive wizard in [Quick Start](./quick-start.md) to pre-fill your Cloudflare API Token permissions and links. Hosting on your own VPS with Docker or Bun? See [Self-Hosting & Docker](./self-host.md). Upgrading from Rin v0.3.x? Follow [Migrating from Rin v0.3.x](./migration-v0.md).

## Deploy with the Official Template

### Basic deploy

1. Open [`openRin/rin-template`](https://github.com/openRin/rin-template) and click **Use this template → Create a new repository** to create your blog repository.
2. Create a Cloudflare API token using the permissions table below (only 4 permissions are required for Basic mode).
3. Under **Settings → Secrets and variables → Actions → Secrets**, add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
4. Run the deploy workflow in the **Actions** tab. Copy your `https://<worker>.<subdomain>.workers.dev` URL from the end of the deploy log (or Cloudflare Dashboard → **Workers & Pages**), verify `/api/v1/health`, and open `/admin/setup` to complete setup.

### Custom domain and static acceleration

1. Make sure your API token includes the **Recommended** permissions below (5 auto-prefilled plus 2 Zone rule permissions added manually).
2. Under **Actions → Variables** (not Secrets), add `SITE_DOMAIN=blog.example.com`.
3. Re-run the deploy workflow, verify `https://blog.example.com/api/v1/health`, then sign in to Admin and click **Sync Static Cache** in the bottom-right prompt. Frontend assets and Admin are served via Workers Static Assets (0 Worker requests, 0 R2 uploads).

> [!TIP]
> A newly attached R2 custom domain can return `Error 1014` or `InternalError` for 1 to 5 minutes while Cloudflare finishes provisioning its edge certificate.

### Token permissions

This list matches the interactive wizard in [Quick Start](./quick-start.md):

| Mode | Permission | Access | Purpose & How to Add |
| :--- | :--- | :--- | :--- |
| Basic (required) | Workers Scripts | Edit | Deploy and update the Worker |
| Basic (required) | D1 | Edit | Create and manage the D1 database |
| Basic (required) | Queues | Edit | Create and bind the background task queue |
| Basic (required) | Account Settings | Read | Read account metadata |
| Recommended | Workers R2 Storage | Edit | Create & bind the static cache R2 bucket (prefilled; verify on form) |
| Recommended | Zone | Read | Look up the custom domain zone (prefilled) |
| Recommended | Workers Routes | Edit | Configure `/api/*`, `/admin/*`, etc. routes (prefilled) |
| Recommended | Zone DNS | Edit | Manage DNS records for your custom domain (prefilled) |
| Recommended | Cache Purge | Purge | Purge edge cache on updates (prefilled) |
| Recommended (manual) | Zone · Cache Rules | Edit | Configure static asset & HTML cache rules (add manually on form) |
| Recommended (manual) | Zone · Transform Rules | Edit | Configure static HTML rewrite rules (add manually on form) |

<details>
<summary>Local CLI deploy (from your template repository)</summary>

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

</details>

## Release Channels and Upgrades

Set `RIN_VERSION` under **Actions → Variables**—or switch channels and trigger updates from **Admin → Modules → Deploy & Updates** once your GitHub App is connected:

| `RIN_VERSION` Value | Channel | Best For |
| :--- | :--- | :--- |
| `release` (or `latest`) | Stable release (npm) | Production blogs (default, recommended) |
| `rc` | Release candidate (npm) | Final verification ahead of stable |
| `alpha` | Alpha preview (npm) | Early testing of upcoming `release/*` builds |
| `nightly` | Daily snapshot (npm) | Automated daily build (01:30 UTC; skipped when no non-doc commits landed) |
| `dev` | Source-built (`main`) | Built directly from `main` in CI (not published to npm); for contributors |
| `1.0.0` (example) | Exact semver pin | Fully frozen deployments |

> [!WARNING]
> The `dev` channel builds from bleeding-edge `main` commits, is **unstable**, and may contain breaking changes or unfinalized database migrations. Always export a full `.zip` backup or back up your D1 database before switching to `dev`.

## Bindings Overview

| Binding | Type | Required | Purpose | Default & Override |
| :--- | :--- | :---: | :--- | :--- |
| `DB` | D1 Database | Yes | Primary blog database | Defaults to `apac`; override with `D1_LOCATION=wnam\|enam\|weur\|eeur\|apac\|oc` |
| `TASK_QUEUE` | Queue | Yes | Async compilation, AI, static cache & notifications | `max_batch_size: 1`; override name with `QUEUE_NAME` |
| `SITE_BUCKET` | R2 Bucket | No | Pre-rendered static HTML & feeds | Auto-created when `SITE_DOMAIN` is set (**never share with media**) |
| `MEDIA_BUCKET` | R2 Bucket | No | Uploaded media with presigned PUT | Bind manually and set a separate media domain (or use S3-compatible storage) |
| `AI` | Workers AI | No | Free edge AI for summaries & translation | Auto-detected when bound in Dashboard |
| `IMAGES` | Cloudflare Images | No | Automatic image resizing & avatar compression | Auto-detected when bound in Dashboard |
| `RATE_LIMITER` / `ANALYTICS_ENGINE` | Platform bindings | No | Rate limiting or extended analytics | Auto-detected when bound; preserved across deploys |

<details>
<summary>Migrating D1 to another region</summary>

If you previously created your D1 database in an unintended region, use the standalone official [`openRin/plugin-db-migrator`](https://github.com/openRin/plugin-db-migrator) plugin (**not installed by default**):

1. Add `openRin/plugin-db-migrator#main` to `RIN_PLUGINS` (newline- or comma-separated in **Actions → Variables**) and redeploy.
2. Create a new D1 database in your target region (for example: `bun x wrangler d1 create rin-apac --location apac`).
3. Bind it to your Worker as a second D1 binding (such as `DB_TARGET`) in **Workers & Pages → Settings → Bindings**.
4. Open **Admin → System → DB Migrator**, select `DB` → `DB_TARGET`, and run the Queue-driven migration.
5. Once row counts verify cleanly, point the primary `DB` binding to the new database, remove `DB_TARGET`, and remove `openRin/plugin-db-migrator#main` from `RIN_PLUGINS`.

</details>

## Migrating from Legacy Versions

If you are upgrading from Rin v0.3.x (`legacy` branch), update your legacy site to `v0.3.2`, export a `.zip` backup archive, and follow [Migrating from Rin v0.3.x](./migration-v0.md).
