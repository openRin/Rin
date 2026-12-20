# 自托管与 Docker 部署

除了部署到 Cloudflare Workers，Rin 也支持在任意 Linux VPS、云服务器或家庭实验室上通过 **Docker** 或 **Bun** 直接自托管——适合国内备案域名访问、数据完全本地化或内网部署场景。

> [!TIP]
> `openrin start` 运行的是与 Cloudflare 完全相同的编译产物与插件（通过 Bun 内置 SQLite 适配 D1、本地磁盘目录模拟 R2、进程内任务队列与定时调度），**零分叉、功能完全一致**，且同样基于官方模板 [`openRin/rin-template`](https://github.com/openRin/rin-template) 启动。

## 使用 Docker Compose 部署（推荐）

### 1. 克隆模板并启动

```bash
git clone https://github.com/openRin/rin-template.git my-rin-blog
cd my-rin-blog

# 容器默认以非 root 用户 bun (UID 1000) 运行，提前授权数据目录
mkdir -p data && chown -R 1000:1000 data

SITE_ORIGIN=https://blog.example.com docker compose up -d --build
```

启动完成后：

1. 检查健康状态：`curl http://127.0.0.1:3000/api/v1/health`（Compose 已内置 30 秒周期健康检查）。
2. 配置好下方反向代理与 HTTPS 后，访问 `https://blog.example.com/admin/setup` 创建管理员账号并完成初始化。

### 2. 指定版本频道或扩展插件（可选）

你可以在仓库根目录创建一个 `.env` 文件，无需修改 `docker-compose.yml` 即可定制端口、版本与额外插件：

```env
SITE_ORIGIN=https://blog.example.com
RIN_PORT=3000
# 可选：release（默认）/ nightly 或精确 npm 版本号（如 1.2.0；历史 rc、alpha 自动映射到 release）
RIN_VERSION=release
# 可选：构建时打包的官方或社区插件（多个用逗号分隔）
RIN_PLUGINS=openRin/theme-shiue#main,openRin/plugin-guestbook#main
```

修改后重新构建并重启即可生效：

```bash
docker compose up -d --build
```

> [!WARNING]
> Docker 构建仅支持 npm 发布频道（`release`、`nightly`；历史 `rc`、`alpha` 自动映射到 `release`）或精确 semver 版本号，不支持 `dev` 或 `beta`。

## 直接使用 Bun 运行（无 Docker）

如果你的服务器已安装 Bun（建议 `1.4+`），也可以直接构建并在宿主机运行：

```bash
git clone https://github.com/openRin/rin-template.git my-rin-blog
cd my-rin-blog

bun install
bun run build

# 启动服务（数据库迁移会在启动时自动执行）
SITE_ORIGIN=https://blog.example.com bun run start -- --host 0.0.0.0 --port 3000 --data-dir ./data
```

如果不想提前单独执行 `bun run build`，也可以在启动时加上 `--build` 参数自动完成构建。

<details>
<summary>使用 systemd 守护进程（Linux 宿主机）</summary>

将以下内容保存为 `/etc/systemd/system/rin.service`（按实际路径与用户调整）：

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

启用并启动服务：

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now rin
sudo systemctl status rin
```

</details>

## 反向代理与 HTTPS

生产环境请务必在 Rin 前置反向代理负责 TLS 终止，并设置正确的 `SITE_ORIGIN=https://blog.example.com`。该变量用于生成规范链接（canonical）、RSS / Atom / JSON 订阅源、`sitemap.xml`、OAuth 回调地址与通知邮件中的站点链接。

### Caddy（自动 HTTPS，推荐）

```caddyfile
blog.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

<details>
<summary>Nginx 反向代理配置示例</summary>

```nginx
server {
    listen 443 ssl http2;
    server_name blog.example.com;

    ssl_certificate     /path/to/fullchain.pem;
    ssl_certificate_key /path/to/privkey.pem;

    # 允许后台上传最大 20 MB 图片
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

## 环境变量与启动参数

| 变量 / 参数 | 默认值 | 适用范围 | 说明 |
| :--- | :--- | :--- | :--- |
| `SITE_ORIGIN` | 空 | 运行时 | 站点公开 HTTPS 来源（如 `https://blog.example.com`），反代场景强烈建议配置 |
| `HOST` / `--host` | `0.0.0.0` | 运行时 | 监听地址（反代在本机时可设为 `127.0.0.1`） |
| `PORT` / `--port` | `3000` | 运行时 | 容器/进程监听端口 |
| `DATA_DIR` / `RIN_DATA_DIR` / `--data-dir` | `./data`（Docker 为 `/data`） | 运行时 | SQLite 数据库与本地存储桶根目录 |
| `LOCAL_BUCKET` | `true` | 运行时 | 设为 `true` 时将上传媒体存入 `./data/bucket/`；接入外部 S3/MinIO/R2 时设为 `false` |
| `LOCAL_SITE_BUCKET` | `false` | 运行时 | 可选开启本地静态 HTML 镜像桶（`./data/site-bucket/`） |
| `WORKER_CRONS` | `wrangler.jsonc` 中的配置 | 运行时 | 逗号分隔的 Cron 表达式，覆盖内置定时任务调度 |
| `RIN_PORT` | `3000` | Docker Compose | 宿主机映射端口（`${RIN_PORT}:3000`） |
| `RIN_VERSION` | 模板默认 | Docker 构建 | 覆盖 `@openrin/preset-blog` 频道（`release`、`nightly`；`rc`、`alpha` 自动映射到 `release`）或精确版本号 |
| `RIN_PLUGINS` | 空 | 构建 / 运行时 | 额外打包的 GitHub 或 npm 插件列表（变更后需重新构建） |

## 存储、备份与升级

### 数据目录结构

所有持久化状态均集中在 `./data/` 目录中：

- `./data/rin.sqlite`：SQLite 主数据库（WAL 模式，启动时自动应用待执行迁移）。
- `./data/bucket/`：本地媒体存储目录（`LOCAL_BUCKET=true` 时启用）。
- `./data/site-bucket/`：本地静态页面镜像目录（仅 `LOCAL_SITE_BUCKET=true` 时创建）。

### 外部对象存储（S3 / MinIO / R2）

如果希望将图片与附件存放在外部对象存储或 CDN 上：

1. 将环境变量设为 `LOCAL_BUCKET=false` 并重启服务。
2. 登录 **管理后台 → 设置 → 对象存储**，填入兼容 S3 的 Endpoint、Bucket、密钥与公开访问域名（如 `https://media.example.com`）。

### 备份与升级

- **备份**：在 **管理后台 → 内容导入** 导出完整 `.zip` 备份包，或直接备份整个 `./data/` 目录（若需在线热备数据库，建议使用 `sqlite3 ./data/rin.sqlite ".backup './rin-backup.sqlite'"`）。
- **升级 / 增删插件**：
  - Docker：`docker compose up -d --build`
  - Bun 宿主机：`bun install && bun run build` 后重启进程
  - 新增数据库迁移会在下次启动时自动执行。

### 与 Cloudflare 专属能力的差异

以下绑定仅存在于 Cloudflare 平台，自托管环境会自动优雅降级并提供标准替代方案：

- **AI 摘要与翻译**：无 Workers AI 绑定，请在 **站点设置 → AI** 配置任意兼容 OpenAI 的接口地址与密钥。
- **图片压缩与 BlurHash**：无 Cloudflare Images 绑定，媒体库与友链头像会自动回退为浏览器端压缩与模糊占位计算。
- **邮件通知**：无原生 `send_email` 绑定，请在 **管理后台 → 通知** 中使用 **Resend 邮件** 或 **Webhook** 渠道。
