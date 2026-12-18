# 部署指南

Rin 只需要 Cloudflare Workers 和 D1 免费版就能运行。你可以先用默认域名快速上线，有自己域名后再加一个变量开启 [R2 写穿透镜像](../r2-mirror.md)。

## 方式一：Fork + GitHub Actions（推荐）

### 基础部署

1. 打开 [openRin/Rin](https://github.com/openRin/Rin) 点击 **Fork**，取消勾选 **Copy the `main` branch only**，确保仓库里包含 `next` 分支。
2. 在 Cloudflare Dashboard 创建一个 API Token，包含以下三项权限：
   - Account → Workers Scripts → Edit
   - Account → D1 → Edit
   - Account → Account Settings → Read
3. 打开你的 GitHub 仓库，进入 **Settings → Secrets and variables → Actions → Secrets**，添加 `CLOUDFLARE_API_TOKEN` 和 `CLOUDFLARE_ACCOUNT_ID`。
4. 在 **Actions** 页面运行 **Deploy to Cloudflare Workers**（分支选择 `next`）。部署完成后访问 `https://<your-worker>.workers.dev/admin/setup` 完成初始化。

### 绑定域名并开启 R2 镜像

1. 为上面的 API Token 追加五项权限：Account 级的 `Workers R2 Storage: Edit`，以及 Zone 级的 `Zone: Read`、`Workers Routes: Edit`、`Transform Rules: Edit`、`Cache Rules: Edit`。
2. 在仓库的 **Actions → Variables**（注意不是 Secrets）中添加 `SITE_DOMAIN=blog.example.com`。
3. 重新运行一次部署工作流，随后登录管理后台，点击右下角提示中的 **立即同步镜像**。

> [!TIP]
> 新绑定的 R2 自定义域名在最初 1 到 5 分钟内可能短暂提示 `Error 1014` 或 `InternalError`，等边缘证书初始化完成后刷新即可。

## 方式二：Cloudflare Workers 连接 GitHub

1. 在 Cloudflare Dashboard 进入 **Workers & Pages → Create → Import a repository**，选择你的 Fork，生产分支设为 `next`。
2. 构建命令填 `bun run build`，部署命令填 `bun run deploy`。
3. 在 **Settings → Bindings** 绑定一个 D1 数据库（变量名 `DB`）和一个 Cloudflare Queue（变量名 `TASK_QUEUE`，推荐 `max_batch_size: 1`、`max_batch_timeout: 5`）。
4. 部署完成后访问 `/admin/setup` 初始化。如果要开启 R2 镜像，同样在环境变量中添加 `SITE_DOMAIN=blog.example.com` 并配置 `CLOUDFLARE_API_TOKEN`。

后续版本如果包含数据库结构变更，打开 **站点设置** 时顶部会自动出现 **应用数据库迁移** 按钮，点一下即可完成升级。

## 方式三：本地 CLI 部署

```bash
bun install

# 仅部署到 workers.dev
bun x wrangler login
bun run deploy

# 绑定自定义域名并开启 R2 镜像
export CLOUDFLARE_API_TOKEN=...
export CLOUDFLARE_ACCOUNT_ID=...
SITE_DOMAIN=blog.example.com bun run deploy
```

## 轻量模板与版本频道

如果你不想 Fork 整个单体仓库，可以直接使用只包含少量配置文件的轻量模板仓库，通过单个 `@openrin/preset-blog` 依赖完成构建与部署：

1. 在 `package.json` 中仅声明 `@openrin/preset-blog` 依赖，在 `rin.config.ts` 中导出 `defineBlogAppConfig()`。
2. 在仓库 **Actions → Variables** 中设置 `RIN_VERSION` 选择要跟随的发布频道或精确版本，无需手动同步上游源码：

| `RIN_VERSION` 取值 | 发布频道 | 适用场景 |
| :--- | :--- | :--- |
| `release`（或 `latest`） | 正式稳定版 | 生产博客站点（推荐） |
| `beta` | 测试候选版 | 提前验证即将发布的稳定版本 |
| `alpha` | 预览版 | 抢先体验新特性 |
| `nightly` | 每日构建版 | 每天 UTC 01:30 自动构建的最新快照 |
| `dev` | 开发提交版 | 每次 `next` 分支提交后自动发布 |
| `1.0.1-alpha25` | 锁定精确版本 | 需要完全冻结依赖版本时使用 |

3. 本地或 CI 中直接运行 `openrin build` 与 `openrin deploy` 即可完成构建、D1/Queue 初始化与 R2 镜像同步。

## 媒体存储与可选绑定

- 必需绑定：`DB`（D1 数据库，自动部署脚本默认建在亚太地区 `apac`，可通过 `D1_LOCATION=wnam|enam|weur|eeur|apac|oc` 覆盖）与 `TASK_QUEUE`（Cloudflare Queue，`max_batch_size: 1`；当 `CLOUDFLARE_API_TOKEN` 具备 **Account → Queues → Edit** 权限时由 `@openrin/cli` 自动创建并绑定，可通过 `QUEUE_NAME` 覆盖队列名）。
- Cloudflare R2（推荐）：在 Worker 的 **Bindings** 中添加一个 R2 桶，变量名设为 `MEDIA_BUCKET`（不要与 `SITE_BUCKET` 共用同一个桶），再到 **站点设置** 填写对应的媒体访问域名，例如 `https://media.example.com`。媒体上传默认走签名直传（`presign` → `PUT` → `complete`）。
- S3 兼容存储：在 **站点设置 → 媒体存储（R2 / S3）** 直接填写 Endpoint、Bucket 和访问密钥即可（支持 AWS SigV4 签名直传）。
- 可选绑定：在 Dashboard 中绑定 `AI`（Workers AI）、`IMAGES`、`RATE_LIMITER`、`ANALYTICS_ENGINE` 或添加 Cron Trigger 后，Rin 会自动识别并启用它们，后续部署不会覆盖你在 Dashboard 里手动加的绑定。

## 将 D1 数据库迁移到其他地区

如果你此前不小心将 D1 创建在了错误地区，可使用官方独立插件 **D1 数据库迁移**（[`openRin/plugin-db-migrator`](https://github.com/openRin/plugin-db-migrator)，**默认不安装**）：

1. 在构建环境变量 `RIN_PLUGINS` 中追加 `openRin/plugin-db-migrator#main`（例如在仓库 **Actions → Variables** 中以换行或逗号分隔配置）并重新部署以打包该插件。
2. 在目标地区创建新的 D1 数据库（例如亚太：`bun x wrangler d1 create rin-apac --location apac`）。
3. 在 Cloudflare Dashboard 的 **Workers & Pages → Settings → Bindings** 中将其作为第二个 D1 绑定（如 `DB_TARGET`）挂载到当前 Worker。
4. 打开 **管理后台 → 系统 → 数据库迁移**，选择源库 `DB` 与目标库 `DB_TARGET`，通过 `TASK_QUEUE` 分批完成表结构与数据迁移。
5. 行数核验通过后，在 Cloudflare Dashboard 中将主绑定 `DB` 切换为新数据库、移除临时绑定，并从 `RIN_PLUGINS` 中移除 `openRin/plugin-db-migrator#main` 即可。

## 从 Rin v0 迁移

1. 在旧版 Rin v0（`main` 分支）的管理后台导出 `.zip` 备份包。
2. 在新站点的 **管理后台 → 内容导入 → Rin 备份包 (.zip)** 上传恢复即可。
