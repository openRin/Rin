# Deploy Rin

Rin runs as a **Unified Cloudflare Worker + D1 Free Tier** with zero required environment variables. A single Worker serves public SSR pages, the REST API (`/api/v1/*`), and the embedded Admin SPA (`/admin/*`).

---

## 1. Deploy via CLI

```bash
bun install
bun run deploy
```

Custom Worker or D1 database names:

```bash
WORKER_NAME=my-blog DB_NAME=my-blog-db bun run deploy
```

`bun run deploy` automatically ensures the D1 database exists, enables read replication if available, applies D1 migrations, syncs `RIN_PLUGINS`, builds Admin + Web, and deploys via Wrangler.

---

## 2. Deploy via GitHub Actions

1. Add repository secrets in **Settings → Secrets and variables → Actions → Secrets**:
   - `CLOUDFLARE_API_TOKEN` (Workers Scripts Edit, D1 Edit, Account Settings Read)
   - `CLOUDFLARE_ACCOUNT_ID`
2. *(Optional)* Add a repository variable `RIN_PLUGINS` under **Variables** to bundle community themes or feature modules (see [Community Plugins Guide](./plugins.md)).
3. Run **Deploy to Cloudflare Workers** manually via `workflow_dispatch` (or push to the configured branch).
4. Open `https://<your-worker>.workers.dev/admin/setup` to initialize your administrator account and site settings.

---

## 3. Media Storage: Dynamic R2 Binding (No Rebuild Required) or S3

### Option A: Cloudflare R2 (Zero Rebuild)

You can bind an R2 bucket directly in the Cloudflare Dashboard at any time without modifying code or redeploying:

1. Open **Cloudflare Dashboard → Workers & Pages → your Worker → Settings → Bindings**.
2. Click **Add → R2 bucket**.
3. Set the **Variable name** to `MEDIA_BUCKET` (recommended, though Rin automatically detects any R2 bucket binding name) and select your bucket.
4. Save—uploads immediately go to R2. If you also configure a custom R2 public domain in **Admin → Settings → Public Access Host**, Rin returns that domain; otherwise media is served safely via `/blob/<key>`.

### Option B: S3-Compatible Storage

Configure S3 credentials in **Admin → Settings → Media Storage (R2 / S3)**:

- **S3 Endpoint**, **Bucket**, **Region**, **Access Key ID**, **Secret Access Key**.
- **Force Path-Style**: Enable for MinIO, Tencent COS, or custom S3 providers that require `https://endpoint/bucket/key`.
- **Storage Folder Prefix** (`s3Folder`): Optional path prefix such as `uploads`.
- **Public Access Host**: Optional CDN/public domain. Leave empty to serve objects through Rin's `/blob/*` proxy.

---

## 4. Optional Bindings & Turnstile

- **Queues (`TASK_QUEUE`) & Cron (`triggers.crons`)**: Edit [wrangler.jsonc](../../apps/web/wrangler.jsonc) if you want Queue-backed AI summaries/webhooks or scheduled friend link health checks; otherwise Rin falls back to `ctx.waitUntil()` and manual checks in Admin.
- **Cloudflare Turnstile**: Enable in **Admin → Settings → Integrations**, enter your Turnstile **Site Key** and **Secret Key**, and public comments + friend link applications are protected automatically.

---

## 5. Migrating from Rin v0 (`main`)

1. In your existing Rin v0 (`main`) Admin panel, export a full backup `.zip` archive (`rin-export-v1` containing entries, images, aliases, moments, comments, and friends).
2. In your new Rin instance, open **Admin → Importer → Rin Backup (.zip)** and upload the `.zip` archive.
