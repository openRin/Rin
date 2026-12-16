# Deploy Guide

Rin runs on **Cloudflare Workers + D1 Free Tier**. Start with a **minimal viable deploy** (least-privilege token and zero variables), then upgrade to the recommended **[R2 Write-Through Mirror](../r2-mirror.md)** (**0 Worker requests on reads**) once you attach a domain.

---

## 1. Fork + GitHub Actions (Recommended)

### Step 1: Minimal Viable Deploy (Zero Variables)

1. **Fork the repository**: Open [openRin/Rin](https://github.com/openRin/Rin), click **Fork**, and uncheck **"Copy the `main` branch only"** so `next` is included.
2. **Create a least-privilege `CLOUDFLARE_API_TOKEN`** with only these **3 permissions**:

   | Scope | Permission | Access | Purpose |
   | :--- | :--- | :--- | :--- |
   | **Account** | Workers Scripts | **Edit** | Deploy Worker and static assets |
   | **Account** | D1 | **Edit** | Auto-create D1 database and apply migrations |
   | **Account** | Account Settings | **Read** | Verify account and preserve bindings |

3. **Add Secrets** (**Settings → Secrets and variables → Actions → Secrets**):
   - `CLOUDFLARE_API_TOKEN`
   - `CLOUDFLARE_ACCOUNT_ID`
4. Trigger **Deploy to Cloudflare Workers** on `next` (or push a commit to `next`).
5. Visit `https://<your-worker>.workers.dev/admin/setup` to initialize your site.

### Step 2: Upgrade to Recommended R2 Mirror

Once you have a domain on Cloudflare, enable **0-Worker reads** in two steps:

1. **Add R2 & Zone permissions to `CLOUDFLARE_API_TOKEN`**:

   | Scope | Permission | Access | Purpose |
   | :--- | :--- | :--- | :--- |
   | **Account** | Workers R2 Storage | **Edit** | Create `SITE_BUCKET`, upload assets, attach custom domain |
   | **Zone** | Zone | **Read** | Resolve Zone ID from `SITE_DOMAIN` |
   | **Zone** | Workers Routes | **Edit** | Mount Worker on `/api/*` only |
   | **Zone** | Transform Rules | **Edit** | Provision 3 Free-Plan Clean URL rewrite rules |
   | **Zone** | Cache Rules | **Edit** | Provision static HTML & asset cache rule |

   > Note: `Zone`, `Workers Routes`, `Transform Rules`, and `Cache Rules` only appear in a **Zone** policy. When editing the token, click **+ Add new policy → Add new Zone policy**, add those 4 permissions, and select your target domain (or All zones).

2. **Add 1 Variable** (**Actions → Variables** tab — not **Secrets**):
   - `SITE_DOMAIN`: `blog.example.com`
3. Re-run **Deploy to Cloudflare Workers** (if **Run workflow** is hidden on a non-default branch, click **Re-run all jobs** on the latest run).
4. Once deployed, open the **Admin Panel** (Dashboard or **Settings**) and click **Sync Mirror Now** in the top banner to populate the initial mirror.

   > Note: For **1–5 minutes** after a domain is first attached to an R2 Custom Domain, Cloudflare's edge may briefly return **`Error 1014`** or **`InternalError`** while routing and SSL initialize. This is expected — wait a minute and refresh.

> *(Optional variables: `WORKER_NAME`, `DB_NAME`, `SITE_BUCKET_NAME`, `WORKER_CRONS`, `RIN_PLUGINS`)*

---

## 2. Cloudflare Workers Git Integration

For managing builds directly inside the Cloudflare Dashboard:

### Step 1: Minimal Viable Deploy (Zero Secrets)

1. **Fork the repository** (uncheck **"Copy the `main` branch only"** to include `next`).
2. **Import repository**: In **Cloudflare Dashboard → Workers & Pages → Create → Import a repository**, select your fork and set **Production branch** to `next`.
3. **Build & deploy commands**:
   - **Build command**: `bun run build`
   - **Deploy command**: `bun run deploy`
4. **Bind D1**: Open **Worker → Settings → Bindings → Add → D1 database**, set **Variable name** to `DB`, and create or select a database.
5. **Initialize**: Visit `https://<your-worker>.workers.dev/admin/setup` (visiting `/` on an empty database also redirects there).

### Step 2: Upgrade to Recommended R2 Mirror

1. **Recommended (auto-provision rules)**: Add `SITE_DOMAIN=blog.example.com`, `CLOUDFLARE_API_TOKEN` (with the R2 + Zone permissions above), and `CLOUDFLARE_ACCOUNT_ID` to your Workers Builds variables and re-deploy. `bun run deploy` will create `SITE_BUCKET`, attach the Custom Domain, mount `/api/*`, and provision the 3 Clean URL Transform Rules + 1 Cache Rule automatically.
2. **Manual Dashboard setup (no token)**: Bind a dedicated cache bucket as `SITE_BUCKET` (separate from `MEDIA_BUCKET`), attach Custom Domain `blog.example.com` to `SITE_BUCKET`, set Worker Route to `blog.example.com/api/*` only, and manually add Transform Rules (rewriting `/`, `/post/*`, and `/admin/*` to `index.html`) plus an HTML Cache Rule in **Rules** (R2 Custom Domains do not resolve `index.html` or cache HTML by default).
3. After setup, open the **Admin Panel** (Dashboard or **Settings**) and click **Sync Mirror Now** to populate the initial mirror (if you briefly see `Error 1014` or `InternalError` during the first 1–5 minutes, wait for R2 Custom Domain edge initialization and refresh).

> When future updates add database migrations, **Admin → Settings** shows a one-click **Apply Database Migrations** banner.

---

## 3. Local CLI

```bash
bun install

# Minimal viable deploy (Wrangler login only, no API token needed)
bun x wrangler login
bun run deploy

# Recommended (custom domain + 0-Worker R2 Write-Through Mirror; token needed to auto-provision Zone rules)
export CLOUDFLARE_API_TOKEN=...
export CLOUDFLARE_ACCOUNT_ID=...
SITE_DOMAIN=blog.example.com bun run deploy
```

`bun run deploy` (`scripts/deploy-cf.ts`) provisions D1 and `SITE_BUCKET` (using Wrangler CLI when no API token is set), enforces dual-bucket isolation, preserves Dashboard bindings, and uploads assets. When `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are set, it also resolves the Zone ID, attaches the R2 Custom Domain, and provisions the 3 Clean URL Transform Rules and edge Cache Rule.

---

## 4. Media Storage

### Cloudflare R2 (Recommended)

1. Open **Cloudflare Dashboard → Workers & Pages → your Worker → Settings → Bindings**.
2. Click **Add → R2 bucket**, set **Variable name** to `MEDIA_BUCKET` (never share the same bucket as `SITE_BUCKET`).
3. Set a separate media custom domain (e.g. `https://media.example.com`) in **Admin → Settings → Public Access Host**.

### S3-Compatible Storage

Configure **S3 Endpoint**, **Bucket**, **Region**, **Access Key ID**, **Secret Access Key**, and optionally **Force Path-Style**, **Storage Folder Prefix** (`s3Folder`), and a separate **Public Access Host** (`s3AccessHost`) under **Admin → Settings → Media Storage (R2 / S3)**.

---

## 5. Optional Bindings & Security

Rin auto-detects additional Dashboard bindings with zero rebuilds:

| Binding Type | Recommended Name | Purpose |
| :--- | :--- | :--- |
| **R2 Static Mirror** | `SITE_BUCKET` | Write-through static mirror cache (see [R2 Write-Through Mirror](../r2-mirror.md)) |
| **Workers AI** | `AI` | Free-tier AI summaries & batch translation fallback |
| **Queues** | `TASK_QUEUE` | Async queue for batch AI translation, summaries, and webhooks |
| **Images** | `IMAGES` | Cloudflare Images binding for media transformations |
| **Rate Limiter** | `RATE_LIMITER` | Edge rate limiting for public endpoints |
| **Analytics Engine** | `ANALYTICS_ENGINE` | Optional custom analytics dataset sink |

- **Cron Triggers**: Add a Cron Trigger directly in **Cloudflare Dashboard → Worker → Settings → Trigger Events → Cron Triggers** (e.g. `*/20 * * * *`) for scheduled friend link health checks — preserved across deployments without editing `wrangler.jsonc` (`WORKER_CRONS` is also supported in CI).
- **Cloudflare Turnstile**: Enter your Turnstile **Site Key** and **Secret Key** in **Admin → Settings → Moderation & Anti-Spam** to protect comments and friend applications.

---

## 6. Migrating from Rin v0

1. Export a full `.zip` backup (`rin-export-v1`) from your Rin v0 (`main`) Admin panel.
2. Upload it under **Admin → Importer → Rin Backup (.zip)** in your new instance.
