# 部署指南

Rin 运行在 **Cloudflare Workers + D1 免费版** 之上，支持**最小可行部署（零变量上线）**，并在绑定域名后一键升级为推荐的 **[R2 写穿透镜像](../r2-mirror.md)**（读流量 **0 Worker 请求**）。

---

## 1. Fork + GitHub Actions（推荐）

先用最小权限与零变量跑通上线，再按需追加 `SITE_DOMAIN` 升级至 R2 写穿透镜像：

### 第一步：最小可行部署（零变量上线）

1. **Fork 仓库**：打开 [openRin/Rin](https://github.com/openRin/Rin) 点击 **Fork**，取消勾选 **"Copy the `main` branch only"**（包含 `next` 分支）。
2. **创建最小权限 `CLOUDFLARE_API_TOKEN`**：在 Cloudflare Dashboard 创建一个仅包含以下 **3 项最小权限** 的 Token：

   | 级别 | 权限项 | 权限 | 用途 |
   | :--- | :--- | :--- | :--- |
   | **Account** | Workers Scripts | **Edit** | 部署 Worker 与静态资源 |
   | **Account** | D1 | **Edit** | 自动创建 D1 数据库并执行迁移 |
   | **Account** | Account Settings | **Read** | 校验 Account 信息与绑定保留 |

3. **添加 Secrets**（仓库 **Settings → Secrets and variables → Actions → Secrets**）：
   - `CLOUDFLARE_API_TOKEN`
   - `CLOUDFLARE_ACCOUNT_ID`
4. 在 **Actions** 页触发 **Deploy to Cloudflare Workers**（选择 `next` 分支），或向 `next` 推送提交。
5. 访问 `https://<your-worker>.workers.dev/admin/setup` 完成初始化即可使用。

### 第二步：升级为推荐配置（开启 R2 写穿透镜像）

当你拥有托管在 Cloudflare 的域名时，只需两步即可将读流量降为 **0 Worker 请求**：

1. **为 `CLOUDFLARE_API_TOKEN` 追加镜像权限**（若仅使用现有 Token，可直接编辑该 Token 追加）：

   | 级别 | 权限项 | 权限 | 用途 |
   | :--- | :--- | :--- | :--- |
   | **Account** | Workers R2 Storage | **Edit** | 自动创建 `SITE_BUCKET` 镜像桶、上传静态资源、绑定自定义域名 |
   | **Zone** | Zone | **Read** | 按域名自动查询 Zone ID |
   | **Zone** | Workers Routes | **Edit** | 将 Worker 路由限制为仅 `/api/*` |
   | **Zone** | Transform Rules | **Edit** | 下发 3 条 Free Plan Clean URL 重写规则 |
   | **Zone** | Cache Rules | **Edit** | 下发静态 HTML / 资源边缘缓存规则 |

   > 提示：`Zone`、`Workers Routes`、`Transform Rules`、`Cache Rules` 属于域名级权限。编辑 Token 时请点击底部的 **+ 添加新策略 → 添加新 Zone 策略**，再在权限下拉框中选择以上 4 项，并将作用域设为目标域名（或所有域名）。

2. **添加 1 个 Variable**（仓库 **Actions → Variables** 标签页，不要填进 **Secrets**）：
   - `SITE_DOMAIN`：`blog.example.com`
3. 重新运行一次 **Deploy to Cloudflare Workers**（若仓库未显示手动触发按钮，可在最近一次部署记录右上角点击 **Re-run all jobs**）。
4. 部署完成后打开 **管理后台**（仪表盘或 **站点设置**）点击顶部建议横幅中的 **立即同步镜像** 完成首次全量镜像。

   > 提示：首次将域名绑定到 R2 Custom Domain 后的 **1–5 分钟**内，Cloudflare 边缘节点正在初始化路由与证书，期间访问可能短暂返回 **`Error 1014`** 或 **`InternalError`**，属正常现象，稍等片刻刷新即可。

> *（其余可选变量：`WORKER_NAME`、`DB_NAME`、`SITE_BUCKET_NAME`、`WORKER_CRONS`、`RIN_PLUGINS`）*

---

## 2. Cloudflare Workers 连接 GitHub

适合直接在 Cloudflare 控制台托管构建与部署：

### 第一步：最小可行部署（零 Secret 上线）

1. **Fork 仓库**（取消勾选 **"Copy the `main` branch only"** 以包含 `next` 分支）。
2. **导入仓库**：打开 **Cloudflare Dashboard → Workers & Pages → Create → Import a repository**，选择你的 Fork 并将 **Production branch** 设为 `next`。
3. **构建与部署命令**：
   - **Build command**：`bun run build`
   - **Deploy command**：`bun run deploy`
4. **绑定 D1 数据库**：进入 **Worker → Settings → Bindings → Add → D1 database**，变量名设为 `DB` 并选择或创建数据库。
5. **完成初始化**：访问 `https://<your-worker>.workers.dev/admin/setup` 创建管理员账号（空库访问首页也会自动跳转至 `/admin/setup`）。

### 第二步：升级为推荐配置（开启 R2 写穿透镜像）

1. **推荐（自动下发规则）**：在构建环境变量中添加 `SITE_DOMAIN=blog.example.com`，并补充包含上文 R2 与 Zone 权限的 `CLOUDFLARE_API_TOKEN` 与 `CLOUDFLARE_ACCOUNT_ID`，重新触发部署；`bun run deploy` 会自动创建 `SITE_BUCKET`、绑定 Custom Domain、将 Worker 路由限制为 `/api/*` 并下发 3 条 Clean URL 重写规则与 1 条边缘缓存规则。
2. **纯控制台手动配置（无 Token）**：绑定独立镜像桶 `SITE_BUCKET`（与 `MEDIA_BUCKET` 分开）、为 `SITE_BUCKET` 绑定 Custom Domain（`blog.example.com`）、将 **Workers Routes** 设为仅 `blog.example.com/api/*`，并在 **Rules → Transform Rules / Cache Rules** 中为 `/`、`/post/*`、`/admin/*` 手动补充 `index.html` 重写规则与静态 HTML 缓存规则（R2 Custom Domain 默认不会自动补全 `index.html` 也不缓存 HTML）。
3. 部署与初始化完成后，在 **管理后台**（仪表盘或 **站点设置**）点击 **立即同步镜像** 完成首次全量镜像（首次绑定 R2 域名的 1–5 分钟内若出现 `Error 1014` 或 `InternalError`，等待边缘初始化完成刷新即可）。

> 后续版本包含数据库结构变更时，**后台 → 站点设置** 顶部会自动弹出「应用数据库迁移」提示，点击即可升级。

---

## 3. 本地 CLI 部署

```bash
bun install

# 最小可行部署（仅需 wrangler login，无需 API Token）
bun x wrangler login
bun run deploy

# 推荐配置（绑定域名并开启 0-Worker R2 写穿透镜像；自动下发域名与 Zone 规则需先导出 Token）
export CLOUDFLARE_API_TOKEN=...
export CLOUDFLARE_ACCOUNT_ID=...
SITE_DOMAIN=blog.example.com bun run deploy
```

`bun run deploy`（`scripts/deploy-cf.ts`）会自动确保 D1 与 `SITE_BUCKET` 存在、校验双桶隔离、保留 Dashboard 绑定并上传静态资源；当提供 `CLOUDFLARE_API_TOKEN` 与 `CLOUDFLARE_ACCOUNT_ID` 时，还会自动解析 Zone ID、绑定 R2 Custom Domain 并下发 3 条 Clean URL 重写规则与 1 条缓存规则。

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
| **Queues** | `TASK_QUEUE` | 批量 AI 翻译、摘要与 Webhook 异步队列 |
| **Images** | `IMAGES` | Cloudflare Images 媒体变换与缩略图生成 |
| **Rate Limiter** | `RATE_LIMITER` | 公开接口边缘限流 |
| **Analytics Engine** | `ANALYTICS_ENGINE` | 可选自定义统计数据集写入 |

- **定时任务（Cron Triggers）**：直接在 **Cloudflare Dashboard → Worker → Settings → Trigger Events → Cron Triggers** 添加（如 `*/20 * * * *`）即可定时执行友链健康检查，跨部署自动保留，无需修改 `wrangler.jsonc`（CI 场景也可选配 `WORKER_CRONS`）。
- **Cloudflare Turnstile**：在 **后台 → 站点设置 → 审核与安全** 填入 **Site Key** 与 **Secret Key**，即可为公开评论与友链申请启用人机验证。

---

## 6. 从 Rin v0 迁移

1. 在 Rin v0（`main`）后台导出完整 `.zip` 备份包（`rin-export-v1`）。
2. 在新实例进入 **后台 → 内容导入 → Rin 备份包 (.zip)** 上传恢复即可。
