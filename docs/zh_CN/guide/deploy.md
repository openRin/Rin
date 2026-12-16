# 部署指南

Rin 只需要 **Cloudflare Workers + D1 免费版**就能跑起来。先零变量快速上线，有自己域名后再加 1 个变量就能开启 **[R2 写穿透镜像](../r2-mirror.md)**（读流量 0 Worker 请求）。

---

## 方式一：Fork + GitHub Actions（推荐）

### 1. 最小可行部署（零变量上线）

1. **Fork 仓库**：打开 [openRin/Rin](https://github.com/openRin/Rin) 点击 **Fork**，记得取消勾选 **"Copy the `main` branch only"**（保留 `next` 分支）。
2. **建一个最小权限 Token**：在 Cloudflare Dashboard 创建仅包含以下 3 项的 `CLOUDFLARE_API_TOKEN`：
   - **Account → Workers Scripts → Edit**（部署 Worker）
   - **Account → D1 → Edit**（创建数据库与迁移）
   - **Account → Account Settings → Read**（校验账号信息）
3. **填入 Secrets**：在仓库 **Settings → Secrets and variables → Actions → Secrets** 添加 `CLOUDFLARE_API_TOKEN` 与 `CLOUDFLARE_ACCOUNT_ID`。
4. **触发部署**：去 **Actions** 运行 **Deploy to Cloudflare Workers**（选 `next` 分支），部署完打开 `https://<your-worker>.workers.dev/admin/setup` 初始化即可。

### 2. 绑定域名，升级为 0-Worker 读流量

1. **给 Token 追加 5 项权限**：`Account → Workers R2 Storage: Edit`，以及 Zone 级的 `Zone: Read`、`Workers Routes: Edit`、`Transform Rules: Edit`、`Cache Rules: Edit`。
2. **添加 Variable**（在 **Actions → Variables** 里，不是 Secrets）：设置 `SITE_DOMAIN=blog.example.com`。
3. 重新跑一次部署工作流，进后台点击顶部横幅中的 **立即同步镜像** 即可。

> [!TIP]
> 新绑定的 R2 Custom Domain 在最初 **1–5 分钟**内可能短暂提示 `Error 1014` 或 `InternalError`，等边缘证书初始化完刷新就好。

---

## 方式二：Cloudflare Workers 连接 GitHub

1. 在 **Cloudflare Dashboard → Workers & Pages → Create → Import a repository** 选择你的 Fork，分支选 `next`。
2. 构建命令填 `bun run build`，部署命令填 `bun run deploy`。
3. 在 **Settings → Bindings** 绑定一个 D1 数据库，变量名填 `DB`。
4. 部署后访问 `/admin/setup` 初始化；要开启 R2 镜像同样只需在环境变量加 `SITE_DOMAIN=blog.example.com` 并提供 Token。

> [!NOTE]
> 后续版本如果有数据库迁移，**后台 → 站点设置** 顶部会自动弹出「应用数据库迁移」按钮，点一下就升级完成。

---

## 方式三：本地 CLI 部署

```bash
bun install

# 最小可行部署（仅需 wrangler login）
bun x wrangler login
bun run deploy

# 绑定域名并开启 R2 写穿透镜像
export CLOUDFLARE_API_TOKEN=...
export CLOUDFLARE_ACCOUNT_ID=...
SITE_DOMAIN=blog.example.com bun run deploy
```

---

## 媒体存储与可选绑定

- **Cloudflare R2（推荐）**：在 Worker 的 **Bindings** 添加 R2 桶，变量名设为 `MEDIA_BUCKET`（**不要**和 `SITE_BUCKET` 用同一个桶），再到 **后台 → 站点设置** 填入媒体域名（如 `https://media.example.com`）。
- **S3 兼容存储**：在 **后台 → 站点设置 → 媒体存储（R2 / S3）** 直接填 Endpoint、Bucket 和密钥即可。
- **可选绑定自动识别**：在 Dashboard 绑定 `AI`（Workers AI）、`TASK_QUEUE`（Queues）、`IMAGES`、`RATE_LIMITER`、`ANALYTICS_ENGINE` 或添加 Cron Trigger 后会自动生效，部署不会覆盖。

---

## 从 Rin v0 迁移

1. 在 Rin v0（`main`）后台导出 `.zip` 备份包。
2. 在新站点 **后台 → 内容导入 → Rin 备份包 (.zip)** 上传恢复。
