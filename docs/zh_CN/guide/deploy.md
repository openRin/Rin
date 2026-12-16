# 部署指南

Rin 运行在 **一体化 Cloudflare Worker + D1 免费版** 之上，无需任何必填环境变量。单个 Worker 同时承担公开站 SSR、REST API（`/api/v1/*`）、MCP 端点（`/api/mcp`）以及内置管理后台 SPA（`/admin/*`）。

---

## 1. Fork + GitHub Actions 自动部署（推荐 · 仅填 1 个 `SITE_DOMAIN` 自动开启 0-Worker R2 镜像）

这是生产环境最推荐的部署方式：只需填写 **1 个域名变量 `SITE_DOMAIN`**，部署脚本即可全自动创建独立镜像桶 `<worker>-site`、绑定 R2 Custom Domain、将 Worker 路由限制在 `/api/*`（读流量 **0 Worker 请求**）、同步静态资源并下发 Free Plan Transform/Cache Rules，同时支持后台 **GitHub App 插件管理器**：

1. **Fork 仓库**：打开 [openRin/Rin](https://github.com/openRin/Rin) 点击 **Fork**，取消勾选 **"Copy the `main` branch only"**（确保包含 `next` 分支）。
2. 在仓库 **Settings → Secrets and variables → Actions → Secrets** 中添加：
   - `CLOUDFLARE_API_TOKEN`（推荐权限：`Workers Scripts: Edit`、`D1: Edit`、`Workers R2 Storage: Edit`、`Zone / Transform Rules + Cache Rules: Edit`、`Account Settings: Read`）
   - `CLOUDFLARE_ACCOUNT_ID`
3. 在 **Actions → Variables** 中只需填写 1 个核心变量即可开启 R2 写穿透镜像：
   - `SITE_DOMAIN`：你的主站域名（如 `blog.example.com`；不填则回退为 `*.workers.dev` Asset-First 模式）
   - *（其余均全自动推断，通常无需填写）*：`WORKER_NAME`（默认 `rin-next`）、`DB_NAME`（默认 `rin-next`）、`SITE_BUCKET_NAME`（默认 `<WORKER_NAME>-site`）、`WORKER_CRONS`、`RIN_PLUGINS`。
4. 在 **Actions** 页手动触发 **Deploy to Cloudflare Workers**（选择 `next` 分支），或向 `next` 分支推送提交。
5. 访问 `https://<SITE_DOMAIN>/admin/setup` 初始化管理员账号与站点设置（直接访问 `https://<SITE_DOMAIN>/` 也会自动跳转至 `/admin/setup`）。

---

## 2. Cloudflare Workers 连接 GitHub 仓库（零 Secret 快速体验 · 支持控制台开启 R2 镜像）

无需配置 GitHub Secrets，直接在 Cloudflare 控制台连接你的 Fork 仓库即可部署：

1. **Fork 仓库**（同样取消勾选 **"Copy the `main` branch only"** 以包含 `next` 分支）。
2. **连接仓库**：登录 **Cloudflare Dashboard → Workers & Pages → Create → Import a repository**，选择你 Fork 的仓库并将 **Production branch** 设为 `next`。
3. **构建配置**：
   - **Build command**：`bun run build`
   - **Deploy command**：保持默认 `npx wrangler deploy`（或设为 `bun run deploy`）
   - *（可选）* 在环境变量中配置 `RIN_PLUGINS`（如 `openRin/theme-shiue`）启用社区主题或插件。
4. **绑定 D1 数据库**：进入 **Worker → Settings → Bindings → Add → D1 database**，将变量名设为 `DB` 并创建或选择一个 D1 数据库。
5. **开启推荐的 R2 Write-Through Mirror（可选，强烈推荐）**：
   - 进入 **Worker → Settings → Bindings → Add → R2 bucket**，添加独立的镜像缓存桶 `SITE_BUCKET`（**必须与媒体桶 `MEDIA_BUCKET` 分开**），并在环境变量中添加 `SITE_DOMAIN=blog.example.com`；
   - 在 Cloudflare Dashboard 为 `SITE_BUCKET` 绑定 Custom Domain（`blog.example.com`），并在 **Workers Routes** 仅将 `blog.example.com/api/*` 指向该 Worker（若 Deploy command 使用 `bun run deploy` 且 Build Token 具备权限则可自动完成）。
6. **完成初始化**：访问 `https://<your-site>/admin/setup` 创建管理员账号，Rin 会在提交初始化时自动建表并记录迁移状态；若启用了 `SITE_BUCKET`，初始化后调用一次 `POST /api/v1/admin/mirror/sync` 即可完成首次全量镜像。

> 后续版本更新包含新的数据库表结构变更时，**后台 → 站点设置** 顶部会自动弹出「应用数据库迁移」提示，点击一次即可完成升级。

---

## 3. 开发者本地 CLI

```bash
bun install
# 推荐：仅传 1 个 SITE_DOMAIN 自动开启 0-Worker R2 写穿透镜像
SITE_DOMAIN=blog.example.com bun run deploy
```

`bun run deploy`（`scripts/deploy-cf.ts`）会自动确保 D1 数据库与 `SITE_BUCKET`（`<WORKER_NAME>-site`）存在、校验 `SITE_BUCKET` 与 `MEDIA_BUCKET` 严格隔离、绑定 R2 Custom Domain 并下发 Free Plan Transform/Cache Rules、将 Worker 仅挂载在 `/api/*`、同步静态资源、保留 Dashboard 绑定并完成部署。

---

## 4. 媒体存储：免重建动态 R2 绑定或 S3

### 方案 A：Cloudflare R2（免改代码、免重建）

你可以随时在 Cloudflare Dashboard 中直接绑定 R2 存储桶：

1. 打开 **Cloudflare Dashboard → Workers & Pages → 你的 Worker → Settings → Bindings**。
2. 点击 **Add → R2 bucket**。
3. 将 **Variable name** 设为 `MEDIA_BUCKET`（推荐，Rin 也会自动识别除 `SITE_BUCKET` / `MIRROR_BUCKET` 外的任意 R2 绑定）并选择媒体存储桶。
4. 保存后即可立即上传图片到 R2；后续通过 `bun run deploy` 部署时也会自动保留 Dashboard 绑定。若在 **后台 → 站点设置 → 公开访问域名** 填写了自定义 R2 域名（例如 `https://media.example.com`），Rin 会直接返回该域名，否则通过 `/blob/<key>` 安全代理输出。

### 方案 B：S3 兼容对象存储

在 **后台 → 站点设置 → 媒体存储（R2 / S3）** 中填写凭据：

- **S3 Endpoint**、**Bucket**、**Region**、**Access Key ID**、**Secret Access Key**。
- **Force Path-Style**：MinIO、腾讯云 COS 等需要 `https://endpoint/bucket/key` 格式时开启。
- **存储目录前缀**（`s3Folder`）：可选路径前缀，如 `uploads`。
- **公开访问域名**：可选 CDN 或自定义域名；留空则通过 Rin 的 `/blob/*` 代理访问。

---

## 5. 免重建可选绑定与 Turnstile 防刷

Rin 会自动识别 **Cloudflare Dashboard → Workers & Pages → Settings → Bindings** 中额外添加的绑定（无需重建，且跨部署自动保留）：

| 绑定类型 | 推荐变量名 | 用途 |
| :--- | :--- | :--- |
| **Workers AI** | `AI` | 未配置外部 AI Key 时，使用免费 Workers AI（`@cf/meta/llama-3.1-8b-instruct-fast`）生成摘要与批量翻译 |
| **KV Namespace** | `CACHE_KV` | 作为 PoP `caches.default` 的跨数据中心 L2 边缘缓存 |
| **Queues** | `TASK_QUEUE` | 批量 AI 翻译、摘要与 Webhook 的异步任务队列（未绑定时自动回退到 `ctx.waitUntil()`） |
| **Images** | `IMAGES` | Cloudflare Images 媒体变换与缩略图生成绑定 |
| **Rate Limiter** | `RATE_LIMITER` | 公开接口边缘限流 |
| **Analytics Engine** | `ANALYTICS_ENGINE` | 可选自定义统计数据集写入 |
| **R2 静态镜像桶** | `SITE_BUCKET` | 可选静态 HTML/RSS 写穿透镜像缓存桶（**必须与 `MEDIA_BUCKET` 严格隔离**，分别使用独立存储桶与独立域名，如主站 `blog.example.com` 绑 `SITE_BUCKET`，媒体 `media.example.com` 绑 `MEDIA_BUCKET`） |

### 推荐架构：双 R2 写穿透镜像（0 Worker 读请求 · 严格双桶隔离）

启用后，所有公开 HTML、Feed、Sitemap 与前端静态资源直接由 **Cloudflare CDN + R2** 返回（**读请求 0 次 Worker 调用**），发文/改文/删文约 20ms 实时生效：

1. **严格双桶 / 双域名隔离**（防止同源 XSS）：
   - **`SITE_BUCKET`**（默认 `<WORKER_NAME>-site`）→ 通过 R2 Custom Domain 绑定主站域名（如 `blog.example.com`）。
   - **`MEDIA_BUCKET`**（如 `rin-next-media`）→ 通过独立媒体域名（如 `media.example.com`，填入 **后台 → 站点设置 → 公开访问域名** / `s3AccessHost`）或 `/blob/*` 提供访问。
   - **Worker 路由** → **仅**挂载 `blog.example.com/api/*`。
2. **极简参数**：使用 `bun run deploy` 或 GitHub Actions 时**只需配置 `SITE_DOMAIN=blog.example.com`**（`SITE_BUCKET_NAME`、`CLOUDFLARE_ZONE_ID`、`CLOUDFLARE_ZONE_NAME` 均自动推断；如需单独同步静态资源可执行 `SITE_DOMAIN=blog.example.com bun run mirror:sync-assets`）。
3. **首次全量同步**：完成 `/admin/setup` 初始化后，使用管理员身份调用一次 `POST /api/v1/admin/mirror/sync` 将现有页面、Feed 与 Sitemap 写入 `SITE_BUCKET`；此后发文、改文、撤稿/删文及评论审核均自动增量同步。

- **定时任务（`triggers.crons`）**：如需定时执行友链健康检查，可按需编辑 [`wrangler.jsonc`](../../../wrangler.jsonc)；否则也可随时在 **后台 → 友链** 手动触发检测。
- **Cloudflare Turnstile**：在 **后台 → 站点设置 → 审核与安全** 开启并填入 **Site Key** 与 **Secret Key** 后，公开评论与友链申请会自动受人机验证保护。

---

## 6. 从 Rin v0（`main` 分支）迁移

1. 在现有 Rin v0（`main`）后台导出完整 `.zip` 备份包（`rin-export-v1`，包含文章、图片、别名、动态、评论与友链）。
2. 在新实例中进入 **后台 → 内容导入 → Rin 备份包 (.zip)**，勾选需要恢复的数据项并上传 `.zip` 压缩包即可。
