# 部署指南

Rin 运行在 **一体化 Cloudflare Worker + D1 免费版** 之上，无需任何必填环境变量。单个 Worker 同时承担公开站 SSR、REST API（`/api/v1/*`）、MCP 端点（`/api/mcp`）以及内置管理后台 SPA（`/admin/*`）。

---

## 1. 一键部署到 Cloudflare

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/openRin/Rin/tree/next)

点击上方按钮即可将 Rin 克隆到你的仓库并通过 Cloudflare Workers Builds 自动部署。部署完成后访问 `https://<your-worker>.workers.dev/admin/setup` 完成站点初始化。

---

## 2. 通过 CLI 部署

```bash
bun install
bun run deploy
```

自定义 Worker 或 D1 数据库名称：

```bash
WORKER_NAME=my-blog DB_NAME=my-blog-db bun run deploy
```

`bun run deploy`（`scripts/deploy-cf.ts`）会自动确保 D1 数据库存在、按需开启读写分离副本、保留 Cloudflare Dashboard 中手动添加的绑定、执行 D1 迁移、同步 `RIN_PLUGINS`、构建后台与前端并完成 Wrangler 部署。

---

## 3. 通过 GitHub Actions 自动部署

1. 在仓库 **Settings → Secrets and variables → Actions → Secrets** 中添加：
   - `CLOUDFLARE_API_TOKEN`（需具备 Workers Scripts Edit、D1 Edit、Account Settings Read 权限）
   - `CLOUDFLARE_ACCOUNT_ID`
2. *（可选）* 在 **后台 → 功能模块** 连接 **GitHub App 插件管理器**，直接在界面管理 `RIN_PLUGINS` 并触发部署；或在 **Variables** 中手动添加 `RIN_PLUGINS`（详见 [社区插件与主题指南](./plugins.md)）。
3. 通过 `workflow_dispatch` 手动触发 **Deploy to Cloudflare Workers**（或推送到 `next` 分支）。
4. 访问 `https://<your-worker>.workers.dev/admin/setup` 初始化管理员账号与站点设置。

---

## 4. 媒体存储：免重建动态 R2 绑定或 S3

### 方案 A：Cloudflare R2（免改代码、免重建）

你可以随时在 Cloudflare Dashboard 中直接绑定 R2 存储桶：

1. 打开 **Cloudflare Dashboard → Workers & Pages → 你的 Worker → Settings → Bindings**。
2. 点击 **Add → R2 bucket**。
3. 将 **Variable name** 设为 `MEDIA_BUCKET`（推荐，Rin 也会自动识别任意名称的 R2 绑定）并选择存储桶。
4. 保存后即可立即上传图片到 R2；后续通过 `bun run deploy` 部署时也会自动保留 Dashboard 绑定。若在 **后台 → 站点设置 → 公开访问域名** 填写了自定义 R2 域名，Rin 会直接返回该域名，否则通过 `/blob/<key>` 安全代理输出。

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

- **定时任务（`triggers.crons`）**：如需定时执行友链健康检查，可按需编辑 [`wrangler.jsonc`](../../../apps/web/wrangler.jsonc)；否则也可随时在 **后台 → 友链** 手动触发检测。
- **Cloudflare Turnstile**：在 **后台 → 站点设置 → 审核与安全** 开启并填入 **Site Key** 与 **Secret Key** 后，公开评论与友链申请会自动受人机验证保护。

---

## 6. 从 Rin v0（`main` 分支）迁移

1. 在现有 Rin v0（`main`）后台导出完整 `.zip` 备份包（`rin-export-v1`，包含文章、图片、别名、动态、评论与友链）。
2. 在新实例中进入 **后台 → 内容导入 → Rin 备份包 (.zip)**，勾选需要恢复的数据项并上传 `.zip` 压缩包即可。
