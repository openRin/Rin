# 部署指南

[`openRin/rin-template`](https://github.com/openRin/rin-template) 是 Rin 面向用户的**唯一官方安装与部署方式**。你的仓库仅保留轻量配置与 `@openrin/preset-blog` 依赖，无需维护庞大的上游源码即可随发布频道自动升级。

> [!TIP]
> 首次部署建议直接使用 [快速开始](./quick-start.md) 中的交互式向导，可一键预填 Cloudflare API Token 权限并生成配置链接。想在自有 VPS 上使用 Docker 或 Bun 自托管，请查看 [自托管与 Docker 部署](./self-host.md)；如果你要从旧版 Rin v0.3.x 升级，请查看 [从 Rin v0.3.x 迁移](./migration-v0.md)。

## 使用官方模板部署

### 基础部署

1. 打开 [`openRin/rin-template`](https://github.com/openRin/rin-template)，点击 **Use this template → Create a new repository** 创建你的博客仓库。
2. 按下方权限表创建一个 Cloudflare API Token（最小模式只需 4 项基础权限）。
3. 在新仓库的 **Settings → Secrets and variables → Actions → Secrets** 中填入 `CLOUDFLARE_API_TOKEN` 和 `CLOUDFLARE_ACCOUNT_ID`。
4. 在 **Actions** 页面运行部署工作流。完成后从日志末尾或 Cloudflare Dashboard → **Workers & Pages** 复制实际地址（`https://<worker>.<subdomain>.workers.dev`），访问 `/api/v1/health` 确认在线，再打开 `/admin/setup` 完成初始化。

### 绑定自定义域名与加速

1. 确保 API Token 包含下方表格中的**推荐模式**权限（包括自动预填的 5 项和需手动补充的 2 项区域规则权限）。
2. 在仓库的 **Actions → Variables**（注意不是 Secrets）中添加 `SITE_DOMAIN=blog.example.com`。
3. 重新运行一次部署工作流，先通过 `https://blog.example.com/api/v1/health` 确认域名生效，再登录后台点击右下角提示中的 **立即生成静态缓存**。前端资源与管理后台由 Workers Static Assets 直接分发（0 Worker 请求、0 R2 上传）。

> [!TIP]
> 新绑定的 R2 自定义域名在最初 1 到 5 分钟内可能短暂提示 `Error 1014` 或 `InternalError`，等边缘证书签发完成后刷新即可。

### 令牌权限清单

以下权限与 [快速开始](./quick-start.md) 交互式向导完全一致：

| 模式 | 权限名称 | 级别 | 作用与添加方式 |
| :--- | :--- | :--- | :--- |
| 基础（必需） | Workers Scripts | Edit | 部署与更新 Worker |
| 基础（必需） | D1 | Edit | 自动创建与管理 D1 数据库 |
| 基础（必需） | Queues | Edit | 自动创建与绑定后台任务队列 |
| 基础（必需） | Account Settings | Read | 读取账户基础信息 |
| 推荐（域名/加速） | Workers R2 Storage | Edit | 创建并绑定静态缓存 R2 桶（向导自动预填，请在表单核对） |
| 推荐（域名/加速） | Zone | Read | 读取自定义域名所在区域信息（向导自动预填） |
| 推荐（域名/加速） | Workers Routes | Edit | 绑定 `/api/*`、`/admin/*` 等路由（向导自动预填） |
| 推荐（域名/加速） | Zone DNS | Edit | 配置自定义域名解析记录（向导自动预填） |
| 推荐（域名/加速） | Cache Purge | Purge | 在缓存策略或更新后刷新边缘缓存（向导自动预填） |
| 推荐（手动补充） | Zone · Cache Rules | Edit | 自动配置静态资源与页面缓存规则（需在令牌页面手动添加） |
| 推荐（手动补充） | Zone · Transform Rules | Edit | 自动配置静态页面重写规则（需在令牌页面手动添加） |

<details>
<summary>本地命令行部署（从模板仓库运行）</summary>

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

</details>

## 版本频道与升级

在模板仓库 **Actions → Variables** 中设置 `RIN_VERSION`（或关联 GitHub App 后，在 **管理后台 → 功能模块 → 部署与更新** 中切换频道并触发更新）：

| `RIN_VERSION` 取值 | 发布频道 | 适用场景 |
| :--- | :--- | :--- |
| `release`（或 `latest`） | 正式稳定版（npm） | 生产博客站点（默认推荐） |
| `rc` | 候选发布版（npm） | 正式发布前的最终验证 |
| `alpha` | 预览版（npm） | 抢先体验 `release/*` 分支新特性 |
| `nightly` | 每日构建版（npm） | 每天 UTC 01:30 自动构建快照（无非文档变更时自动跳过） |
| `dev` | 源码开发版（`main`） | 由 CI 直接从 `main` 分支源码构建，不发布到 npm，供贡献者尝鲜 |
| `1.0.0`（示例） | 锁定精确 semver 版本 | 需要完全冻结依赖版本时使用 |

> [!WARNING]
> `dev` 频道直接跟踪 `main` 分支最新源码，**极不稳定**，可能包含破坏性变更或未定稿的数据库迁移，**不建议用于生产站点**。切换前请先导出完整 `.zip` 备份或备份 D1 数据库。

## 存储与绑定说明

| 绑定名称 | 类型 | 是否必需 | 用途说明 | 默认值与覆盖方式 |
| :--- | :--- | :---: | :--- | :--- |
| `DB` | D1 数据库 | 必需 | 博客主数据库 | 默认建在亚太 `apac`；可用 `D1_LOCATION=wnam\|enam\|weur\|eeur\|apac\|oc` 覆盖 |
| `TASK_QUEUE` | Queue 队列 | 必需 | 编译、AI、静态缓存与通知异步任务 | 默认 `max_batch_size: 1`；可用 `QUEUE_NAME` 覆盖队列名 |
| `SITE_BUCKET` | R2 存储桶 | 可选 | 存放预渲染后的静态 HTML 与订阅源 | 设置 `SITE_DOMAIN` 后自动创建绑定（**严禁与媒体桶共用**） |
| `MEDIA_BUCKET` | R2 存储桶 | 可选 | 存放上传图片与附件（支持签名直传） | 手动绑定后在 **站点设置** 填写独立媒体域名；也可改用 S3 兼容存储 |
| `AI` | Workers AI | 可选 | 免费调用边缘 AI 生成摘要与翻译 | Dashboard 绑定后自动识别启用 |
| `IMAGES` | Cloudflare Images | 可选 | 自动缩放压缩图片与友链头像 | Dashboard 绑定后自动识别启用 |
| `RATE_LIMITER` / `ANALYTICS_ENGINE` | 平台绑定 | 可选 | 限流或扩展分析指标 | Dashboard 绑定后自动识别，后续部署不会覆盖手动绑定 |

<details>
<summary>将数据库迁移到其他地区</summary>

如果你此前不小心将 D1 创建在了较远地区，可使用官方独立插件 [`openRin/plugin-db-migrator`](https://github.com/openRin/plugin-db-migrator)（默认不安装）：

1. 在构建环境变量 `RIN_PLUGINS` 中追加 `openRin/plugin-db-migrator#main`（多个条目可用换行或逗号分隔）并重新部署。
2. 在目标地区创建新的 D1 数据库（例如：`bun x wrangler d1 create rin-apac --location apac`）。
3. 在 Cloudflare Dashboard 的 **Workers & Pages → Settings → Bindings** 中将其作为第二个 D1 绑定（如 `DB_TARGET`）挂载到当前 Worker。
4. 打开 **管理后台 → 系统 → 数据库迁移**，选择源库 `DB` 与目标库 `DB_TARGET`，通过队列分批完成表结构与数据迁移。
5. 行数核验通过后，在 Cloudflare Dashboard 中将主绑定 `DB` 切换为新数据库、移除临时绑定，并从 `RIN_PLUGINS` 中移除 `openRin/plugin-db-migrator#main`。

</details>

## 从旧版迁移

如果你正在运行旧版 Rin v0.3.x（`legacy` 分支），请先升级旧站至 `v0.3.2` 并导出 `.zip` 备份包，再按 [从 Rin v0.3.x 迁移](./migration-v0.md) 导入全新站点。
