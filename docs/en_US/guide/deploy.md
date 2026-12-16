# Deploy Guide

Rin runs on **Cloudflare Workers + D1 Free Tier** with zero required env vars. Start with a 5-minute deploy, then add one variable (`SITE_DOMAIN`) later for **[R2 Write-Through Mirror](../r2-mirror.md)** (0 Worker requests on reads).

---

## Option 1: Fork + GitHub Actions (Recommended)

### 1. Minimal Deploy (Zero Variables)

1. **Fork**: Fork [openRin/Rin](https://github.com/openRin/Rin) and uncheck **"Copy the `main` branch only"** so `next` is included.
2. **Create Token**: In Cloudflare Dashboard, create `CLOUDFLARE_API_TOKEN` with 3 permissions:
   - **Account → Workers Scripts → Edit**
   - **Account → D1 → Edit**
   - **Account → Account Settings → Read**
3. **Add Secrets**: Under **Settings → Secrets and variables → Actions → Secrets**, add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
4. **Deploy**: Run **Deploy to Cloudflare Workers** on branch `next` in **Actions**, then finish setup at `https://<your-worker>.workers.dev/admin/setup`.

### 2. Upgrade to 0-Worker Reads (Custom Domain)

1. **Add 5 permissions to your Token**: `Account → Workers R2 Storage: Edit`, plus Zone-level `Zone: Read`, `Workers Routes: Edit`, `Transform Rules: Edit`, and `Cache Rules: Edit`.
2. **Add Variable** (under **Actions → Variables**, not Secrets): `SITE_DOMAIN=blog.example.com`.
3. Re-run the deploy workflow, then click **Sync Mirror Now** in Admin.

> [!TIP]
> Newly attached R2 Custom Domains may show `Error 1014` or `InternalError` for **1–5 minutes** while edge routing and TLS initialize.

---

## Option 2: Cloudflare Workers Git Integration

1. Go to **Cloudflare Dashboard → Workers & Pages → Create → Import a repository**, select your fork, and set **Production branch** to `next`.
2. Set **Build command** to `bun run build` and **Deploy command** to `bun run deploy`.
3. Bind a D1 database as `DB` under **Settings → Bindings**, then visit `/admin/setup`.

> [!NOTE]
> Whenever future updates add SQL migrations, **Admin → Settings** shows a one-click **Apply Database Migrations** banner.

---

## Option 3: Local CLI

```bash
bun install

# Minimal deploy (Wrangler login only)
bun x wrangler login
bun run deploy

# With custom domain + R2 Write-Through Mirror
export CLOUDFLARE_API_TOKEN=...
export CLOUDFLARE_ACCOUNT_ID=...
SITE_DOMAIN=blog.example.com bun run deploy
```

---

## Media Storage & Optional Bindings

- **Cloudflare R2 (Recommended)**: Bind an R2 bucket as `MEDIA_BUCKET` (separate from `SITE_BUCKET`) and set your media custom domain under **Admin → Settings**.
- **S3-Compatible Storage**: Enter Endpoint, Bucket, and credentials under **Admin → Settings → Media Storage (R2 / S3)**.
- **Auto-Detected Bindings**: Dashboard bindings for `AI`, `TASK_QUEUE`, `IMAGES`, `RATE_LIMITER`, `ANALYTICS_ENGINE`, and Cron Triggers are detected automatically and preserved across deploys.

---

## Migrating from Rin v0

1. Export a `.zip` backup from your Rin v0 (`main`) Admin panel.
2. Upload it under **Admin → Importer → Rin Backup (.zip)** in your new instance.
