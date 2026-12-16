# 部署指南

Rin 运行在 **Cloudflare Workers + D1 免费版** 之上，推荐配合 **[R2 写穿透镜像](../r2-mirror.md)** 实现读流量 **0 Worker 请求**。

---

## 1. Fork + GitHub Actions（推荐）

只需填写 **1 个域名变量 `SITE_DOMAIN`**，即可全自动创建隔离镜像桶 `<WORKER_NAME>-site`、绑定 R2 Custom Domain、将 Worker 仅挂载在 `/api/*`、同步静态资源并下发 Free Plan Transform/Cache Rules，同时支持后台 **GitHub App 插件管理器**：

1. **Fork 仓库**：打开 [openRin/Rin](https://github.com/openRin/Rin) 点击 **Fork**，取消勾选 **"Copy the `main` branch only"**（包含 `next` 分支）。
2. **添加 Secrets**（**Settings → Secrets and variables → Actions → Secrets**）：
   - `CLOUDFLARE_API_TOKEN`（权限：`Workers Scripts: Edit`、`D1: Edit`、`Workers R2 Storage: Edit`、`Zone / Transform Rules + Cache Rules: Edit`、`Account Settings: Read`）
   - `CLOUDFLARE_ACCOUNT_ID`
3. **添加 Variable**（**Actions → Variables**）：
   - `SITE_DOMAIN`：你的主站域名（如 `blog.example.com`）
   - *（其余可选变量：`WORKER_NAME`、`DB_NAME`、`SITE_BUCKET_NAME`、`WORKER_CRONS`、`RIN_PLUGINS`）*
4. 在 **Actions** 页触发 **Deploy to Cloudflare Workers**（选择 `next` 分支），或向 `next` 推送提交。
5. 访问 `https://<SITE_DOMAIN>/admin/setup` 完成初始化，随后在后台或调用 `POST /api/v1/admin/mirror/sync` 完成首次全量镜像。

---

## 2. Cloudflare Workers 连接 GitHub

适合直接在 Cloudflare 控制台托管构建与部署：

1. **Fork 仓库**（取消勾选 **"Copy the `main` branch only"** 以包含 `next` 分支）。
2. **导入仓库**：打开 **Cloudflare Dashboard → Workers & Pages → Create → Import a repository**，选择你的 Fork 并将 **Production branch** 设为 `next`。
3. **构建与部署命令**：
   - **Build command**：`bun run build`
   - **Deploy command**：`bun run deploy`
4. **绑定 D1 数据库**：进入 **Worker → Settings → Bindings → Add → D1 database**，变量名设为 `DB` 并选择或创建数据库。
5. **开启 R2 写穿透镜像（推荐）**：
   - 进入 **Worker → Settings → Bindings → Add → R2 bucket**，绑定独立镜像桶 `SITE_BUCKET`（必须与媒体桶 `MEDIA_BUCKET` 分开），并在环境变量中添加 `SITE_DOMAIN=blog.example.com`；
   - 在 Cloudflare Dashboard 为 `SITE_BUCKET` 绑定 Custom Domain（`blog.example.com`），并将 **Workers Routes** 仅设置为 `blog.example.com/api/*`。
6. **完成初始化**：访问 `https://<your-site>/admin/setup` 创建管理员账号（空库访问首页也会自动跳转至 `/admin/setup`），随后调用一次 `POST /api/v1/admin/mirror/sync` 完成首次全量镜像。

> 后续版本包含数据库结构变更时，**后台 → 站点设置** 顶部会自动弹出「应用数据库迁移」提示，点击即可升级。

---

## 3. 本地 CLI 部署

```bash
bun install
SITE_DOMAIN=blog.example.com bun run deploy
```

`bun run deploy`（`scripts/deploy-cf.ts`）会自动确保 D1 与 `SITE_BUCKET` 存在、校验双桶隔离、绑定 R2 Custom Domain、下发 Free Plan Transform/Cache Rules、将 Worker 仅挂载在 `/api/*`、同步静态资源并保留 Dashboard 绑定。

---

## 4. 媒体存储

### Cloudflare R2（推荐）

1. 打开 **Cloudflare Dashboard → Workers & Pages → 你的 Worker → Settings → Bindings**。
2. 点击 **Add → R2 bucket**，变量名设为 `MEDIA_BUCKET`（不可与 `SITE_BUCKET` 共用同一存储桶）。
3. 在 **后台 → 站点设置 → 公开访问域名** 填入独立的媒体自定义域名（如 `https://media.example.com`）。

### S3 兼容存储

在 **后台 → 站点设置 → 媒体存储（R2 / S3）** 中填写 **S3 Endpoint**、**Bucket**、**Region**、**Access Key ID**、**Secret Access Key**，并按需配置 **Force Path-Style**、**存储目录前缀**（`s3Folder`）与独立 **公开访问域名**（`s3AccessHost`）。

---

## 5. 可选绑定与安全

Rin 会自动识别 Cloudflare Dashboard 中额外添加的绑定（无需重建，跨部署自动保留）：

| 绑定类型 | 推荐变量名 | 用途 |
| :--- | :--- | :--- |
| **R2 静态镜像桶** | `SITE_BUCKET` | 写穿透静态镜像缓存桶（见 [R2 写穿透镜像](../r2-mirror.md)） |
| **Workers AI** | `AI` | 未配置外部 AI Key 时用于生成摘要与批量翻译 |
| **KV Namespace** | `CACHE_KV` | `caches.default` 的跨数据中心 L2 边缘缓存 |
| **Queues** | `TASK_QUEUE` | 批量 AI 翻译、摘要与 Webhook 异步队列 |
| **Images** | `IMAGES` | Cloudflare Images 媒体变换与缩略图生成 |
| **Rate Limiter** | `RATE_LIMITER` | 公开接口边缘限流 |
| **Analytics Engine** | `ANALYTICS_ENGINE` | 可选自定义统计数据集写入 |

- **定时任务（`triggers.crons`）**：如需定时执行友链健康检查，可在 [`wrangler.jsonc`](../../../wrangler.jsonc) 中取消注释 `triggers.crons`。
- **Cloudflare Turnstile**：在 **后台 → 站点设置 → 审核与安全** 填入 **Site Key** 与 **Secret Key**，即可为公开评论与友链申请启用人机验证。

---

## 6. 从 Rin v0 迁移

1. 在 Rin v0（`main`）后台导出完整 `.zip` 备份包（`rin-export-v1`）。
2. 在新实例进入 **后台 → 内容导入 → Rin 备份包 (.zip)** 上传恢复即可。
