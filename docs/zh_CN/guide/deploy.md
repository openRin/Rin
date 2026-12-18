# 部署指南

Rin 只需要 Cloudflare Workers、D1 和 Queues 免费版就能运行。你可以先用默认域名快速上线，有自己域名后再加一个变量开启 [静态页面加速](../r2-mirror.md)（将公开页面预渲染为静态 HTML 存入 Cloudflare R2，实现静态站级访问速度与近零数据库读取）。

[`openRin/rin-template`](https://github.com/openRin/rin-template) 是面向用户的**唯一官方安装与部署方式**。你的仓库仅保留少量配置与依赖声明（`@openrin/preset-blog`），通过 `RIN_VERSION` 自动拉取对应发布频道的预构建包，无需 Fork 或维护庞大的上游源码。

> [!NOTE]
> 如果你要从旧版 Rin v0（已归档至 `legacy` 分支并冻结于 `v0.3.2`）升级，请查看完整的 [从 Rin v0.3.x 迁移](./migration-v0.md) 指南。

## 使用官方模板部署

### 基础部署

1. 打开 [`openRin/rin-template`](https://github.com/openRin/rin-template)，点击 **Use this template → Create a new repository** 创建你自己的博客仓库。
2. 在 Cloudflare Dashboard 创建一个 API Token，包含以下四项权限：
   - Account → Workers Scripts → Edit
   - Account → D1 → Edit
   - Account → Queues → Edit
   - Account → Account Settings → Read
3. 打开你的 GitHub 仓库，进入 **Settings → Secrets and variables → Actions → Secrets**，添加 `CLOUDFLARE_API_TOKEN` 和 `CLOUDFLARE_ACCOUNT_ID`。
4. 在 **Actions** 页面运行部署工作流。首次部署会自动创建 D1 数据库（`DB`）和 Queue（`TASK_QUEUE`），完成后从部署日志末尾或 Cloudflare Dashboard → **Workers & Pages** 复制实际 Worker 地址（`https://<worker>.<subdomain>.workers.dev`），访问 `https://<worker>.<subdomain>.workers.dev/api/v1/health` 确认服务正常，再打开 `https://<worker>.<subdomain>.workers.dev/admin/setup` 完成初始化。

### 绑定域名并开启静态页面加速

1. 为上面的 API Token 追加五项权限：Account 级的 `Workers R2 Storage: Edit`，以及 Zone 级的 `Zone: Read`、`Workers Routes: Edit`、`Transform Rules: Edit`、`Cache Rules: Edit`。
2. 在仓库的 **Actions → Variables**（注意不是 Secrets）中添加 `SITE_DOMAIN=blog.example.com`。
3. 重新运行一次部署工作流，先通过 `https://blog.example.com/api/v1/health` 确认自定义域名路由生效，再打开 `https://blog.example.com/admin/setup`（已完成初始化则访问 `https://blog.example.com/admin/`）登录管理后台，点击右下角提示中的 **立即生成静态缓存**。前端静态资源（`/assets/*`、`/fonts/*`）与管理后台（`/admin/*`）由 Cloudflare 免费的 Workers Static Assets 直接分发（0 Worker 请求、0 R2 上传），后续部署若前端资源哈希变化会自动触发后台静态页面刷新。

> [!TIP]
> 新绑定的 R2 自定义域名在最初 1 到 5 分钟内可能短暂提示 `Error 1014` 或 `InternalError`，等边缘证书初始化完成后刷新即可。

### 本地 CLI 运行模板仓库

如果你更习惯在本地执行部署，克隆你基于 `openRin/rin-template` 创建的仓库后运行：

```bash
bun install

# 仅部署到 workers.dev
bun x wrangler login
bun run deploy

# 绑定自定义域名并开启静态页面加速
export CLOUDFLARE_API_TOKEN=...
export CLOUDFLARE_ACCOUNT_ID=...
SITE_DOMAIN=blog.example.com bun run deploy
```

后续版本如果包含数据库结构变更，打开 **站点设置** 时顶部会自动出现 **应用数据库迁移** 按钮，点一下即可完成升级。

## 版本频道与升级

在你的模板仓库 **Actions → Variables** 中设置 `RIN_VERSION`（或关联 GitHub App 后，直接在 **管理后台 → 功能模块 → 部署与更新** 标签页中切换频道并触发更新），即可自由选择要跟随的 5 个发布频道或锁定精确版本：

| `RIN_VERSION` 取值 | 发布频道 | 适用场景 |
| :--- | :--- | :--- |
| `release`（或 `latest`） | 正式稳定版（npm） | 生产博客站点（默认推荐） |
| `rc` | 候选发布版（npm） | 正式发布前的最终验证 |
| `alpha` | 预览版（npm） | 抢先体验 `release/*` 分支上的新特性 |
| `nightly` | 每日构建版（npm） | 每天 UTC 01:30 自动构建的最新快照（无非文档变更时自动跳过） |
| `dev` | 源码开发版（`main`） | 由 CI 直接从 `openRin/Rin` 与 `openRin/sdk` 的 `main` 分支源码构建，不发布到 npm，供贡献者与尝鲜测试使用 |
| `1.0.0`（示例） | 锁定精确 semver 版本 | 需要完全冻结依赖版本时使用 |

> [!WARNING]
> `dev` 频道直接跟踪 `main` 分支最新源码，**极不稳定**，可能包含破坏性变更或尚未定稿的数据库结构迁移，**不建议用于生产站点**。切换至 `dev` 频道前，请务必先导出完整 `.zip` 归档或手动备份 D1 数据库。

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

## 从旧版迁移

如果你正在运行旧版 Rin v0.3.x（`legacy` 分支），请先升级旧站至 `v0.3.2` 并导出 `.zip` 备份包，再通过全新模板站点导入。详细步骤请见 [从 Rin v0.3.x 迁移](./migration-v0.md)。
