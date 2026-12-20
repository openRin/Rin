# Self-Hosting & Docker

In addition to Cloudflare Workers, Rin runs cleanly on any Linux VPS, cloud VM, or homelab via **Docker** or **Bun**—ideal when you need domestic ICP-filed access, full data sovereignty, or private network hosting.

> [!TIP]
> `openrin start` runs the **exact same compiled Worker bundle and plugins** with zero-fork parity (Bun's built-in SQLite adapter for D1, a local disk directory for R2, an in-process task queue, static asset serving, and a cron scheduler), launched from the official [`openRin/rin-template`](https://github.com/openRin/rin-template) repository.

## Docker Compose (Recommended)

### 1. Clone the template and start

```bash
git clone https://github.com/openRin/rin-template.git my-rin-blog
cd my-rin-blog

# The container runs as non-root user bun (UID 1000); prepare ownership first
mkdir -p data && chown -R 1000:1000 data

SITE_ORIGIN=https://blog.example.com docker compose up -d --build
```

After startup:

1. Check health: `curl http://127.0.0.1:3000/api/v1/health` (Compose includes a built-in 30-second healthcheck).
2. Put a reverse proxy with HTTPS in front (see below), then open `https://blog.example.com/admin/setup` to create your admin account.

### 2. Pin a release channel or add plugins (optional)

Create a `.env` file in the project root to customize the port, release channel, or extra plugins without editing `docker-compose.yml`:

```env
SITE_ORIGIN=https://blog.example.com
RIN_PORT=3000
# Optional: release (default) / nightly or exact npm semver (e.g. 1.2.0; legacy rc/alpha alias release)
RIN_VERSION=release
# Optional: comma-separated official or community plugins bundled at build time
RIN_PLUGINS=openRin/theme-shiue#main,openRin/plugin-guestbook#main
```

Rebuild and restart whenever you change `RIN_VERSION` or `RIN_PLUGINS`:

```bash
docker compose up -d --build
```

> [!WARNING]
> Docker builds only accept npm release channels (`release`, `nightly`; legacy `rc`/`alpha` map to `release`) or exact semver pins—`dev` and `beta` are rejected.

## Run Directly with Bun (No Docker)

If your server already has Bun installed (`1.4+` recommended), build and start directly on the host:

```bash
git clone https://github.com/openRin/rin-template.git my-rin-blog
cd my-rin-blog

bun install
bun run build

# Database migrations run automatically on startup
SITE_ORIGIN=https://blog.example.com bun run start -- --host 0.0.0.0 --port 3000 --data-dir ./data
```

You can also pass `--build` to `bun run start` to build automatically before launching.

<details>
<summary>Run as a systemd service (Linux host)</summary>

Save the following unit file to `/etc/systemd/system/rin.service` (adjust paths and user to match your server):

```ini
[Unit]
Description=OpenRin Blog (Self-Hosted)
After=network.target

[Service]
Type=simple
User=www-data
WorkingDirectory=/srv/my-rin-blog
Environment=NODE_ENV=production
Environment=HOST=127.0.0.1
Environment=PORT=3000
Environment=DATA_DIR=/srv/my-rin-blog/data
Environment=SITE_ORIGIN=https://blog.example.com
ExecStart=/usr/local/bin/bun run start
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

Enable and start the service:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now rin
sudo systemctl status rin
```

</details>

## Reverse Proxy & HTTPS

In production, terminate TLS with a reverse proxy in front of port `3000` and set `SITE_ORIGIN=https://blog.example.com`. Rin uses `SITE_ORIGIN` for canonical URLs, RSS/Atom/JSON feeds, `sitemap.xml`, OAuth callbacks, and notification links.

### Caddy (Automatic HTTPS, Recommended)

```caddyfile
blog.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

<details>
<summary>Nginx reverse proxy example</summary>

```nginx
server {
    listen 443 ssl http2;
    server_name blog.example.com;

    ssl_certificate     /path/to/fullchain.pem;
    ssl_certificate_key /path/to/privkey.pem;

    # Allow 20 MB image uploads in Admin
    client_max_body_size 25m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

</details>

## Environment Variables & CLI Flags

| Variable / Flag | Default | Scope | Description |
| :--- | :--- | :--- | :--- |
| `SITE_ORIGIN` | empty | Runtime | Public HTTPS origin (e.g. `https://blog.example.com`); strongly recommended behind a proxy |
| `HOST` / `--host` | `0.0.0.0` | Runtime | Bind address (use `127.0.0.1` when proxied locally) |
| `PORT` / `--port` | `3000` | Runtime | Listening port inside the container or host process |
| `DATA_DIR` / `RIN_DATA_DIR` / `--data-dir` | `./data` (`/data` in Docker) | Runtime | Root directory for SQLite and local R2 buckets |
| `LOCAL_BUCKET` | `true` | Runtime | Store uploaded media in `./data/bucket/`; set to `false` when using external S3/MinIO/R2 |
| `LOCAL_SITE_BUCKET` | `false` | Runtime | Optional local static HTML mirror bucket under `./data/site-bucket/` |
| `WORKER_CRONS` | from `wrangler.jsonc` | Runtime | Comma-separated cron expressions overriding scheduled triggers |
| `RIN_PORT` | `3000` | Docker Compose | Host port mapping (`${RIN_PORT}:3000`) |
| `RIN_VERSION` | template default | Docker build | Override `@openrin/preset-blog` channel (`release`, `nightly`; `rc`/`alpha` map to `release`) or exact semver |
| `RIN_PLUGINS` | empty | Build / Runtime | Extra GitHub or npm plugins bundled at build time (rebuild after changes) |

## Storage, Backups & Upgrades

### Data directory layout

All persistent state lives under `./data/`:

- `./data/rin.sqlite`: Primary SQLite database (WAL mode; pending migrations run automatically on startup).
- `./data/bucket/`: Local media storage (active when `LOCAL_BUCKET=true`).
- `./data/site-bucket/`: Local static HTML mirror directory (created only when `LOCAL_SITE_BUCKET=true`).

### External object storage (S3 / MinIO / R2)

To serve uploaded media from external object storage or a CDN:

1. Set `LOCAL_BUCKET=false` and restart Rin.
2. Open **Admin → Settings → Storage** and enter your S3-compatible endpoint, bucket, credentials, and public media host (e.g. `https://media.example.com`).

### Backups & upgrades

- **Backups**: Export a full `.zip` archive from **Admin → Import**, or back up `./data/` directly (for a live SQLite snapshot, run `sqlite3 ./data/rin.sqlite ".backup './rin-backup.sqlite'"`).
- **Upgrades & plugins**:
  - Docker: `docker compose up -d --build`
  - Direct Bun host: `bun install && bun run build`, then restart the process
  - Pending database migrations apply automatically on the next startup.

### Differences from Cloudflare-only bindings

These optional bindings exist only on Cloudflare; when self-hosting, Rin falls back cleanly to standard alternatives:

- **AI summaries & translation**: No Workers AI binding—configure any OpenAI-compatible endpoint and API key under **Site Settings → AI**.
- **Image resizing & BlurHash**: No Cloudflare Images binding—media uploads and friend avatars fall back to browser-side compression and BlurHash generation.
- **Email notifications**: No native `send_email` binding—use **Resend** or **Webhook** channels under **Admin → Notifications**.
