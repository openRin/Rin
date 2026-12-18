# 从 Rin v0.3.x 迁移

如果你正在运行旧版 Rin v0（原主分支，现已归档至 `legacy` 分支并冻结于 `v0.3.2`），可以通过官方归档导出与导入流程平滑升级到 Rin v1。整个过程会在全新的 Worker 与 D1 数据库中完成，迁移期间不会影响正在运行的旧站。

## 迁移前准备

1. **先将旧站升级到 `v0.3.2`**：[`v0.3.2`](https://github.com/openRin/Rin/releases/tag/v0.3.2) 是 `legacy` 分支的最终归档版本，内置了面向 v1 的 `rin-export-v2` 完整 `.zip` 备份导出能力。若你的旧站仍停留在更早的 `v0.3.x` 版本，请先在旧站仓库同步 `legacy` 分支至 `v0.3.2` 并完成一次部署。
2. **确认媒体与域名信息**：记下旧站使用的自定义域名、媒体存储配置（R2 或 S3）以及第三方集成信息（如 GitHub OAuth、Turnstile、通知 Webhook 等），以便在迁移完成后按需补齐。
3. **准备独立资源名**：为新的 Rin v1 站点规划独立的 Worker 名称、D1 数据库名称与队列名称，避免与旧站资源冲突。

## 导出旧站备份

1. 登录已升级至 `v0.3.2` 的旧版 Rin 管理后台。
2. 进入 **站点设置**（Admin Settings），找到数据导出入口，导出完整的 `.zip` 备份包（`rin-export-v2` 格式）。
3. 将生成的 `.zip` 文件下载到本地并妥善保存。

> [!TIP]
> 在新站点验证完成并切换域名之前，请不要删除旧站的 Worker、D1 数据库或 R2 存储桶。旧站可继续正常对外服务，作为零风险回退保障。

## 部署全新的 Rin v1 站点

[`openRin/rin-template`](https://github.com/openRin/rin-template) 是 Rin v1 唯一的官方用户部署方式。

1. 打开 [`openRin/rin-template`](https://github.com/openRin/rin-template)，点击 **Use this template → Create a new repository** 创建你自己的博客仓库。
2. 在新仓库的 **Settings → Secrets and variables → Actions → Secrets** 中配置 `CLOUDFLARE_API_TOKEN`（需包含 **Workers Scripts**、**D1**、**Queues** 编辑权限与 **Account Settings** 只读权限）以及 `CLOUDFLARE_ACCOUNT_ID`。
3. 在 **Actions → Variables** 中可按需配置 `RIN_VERSION`（默认跟踪 `release` 稳定频道）。
4. 运行 GitHub Actions 部署工作流，等待自动创建全新的 D1 数据库（`DB`）和队列（`TASK_QUEUE`）并上线。

完整的权限说明、媒体存储绑定与可选静态页面加速配置可参考 [部署指南](./deploy.md)。

## 初始化并导入备份

1. 从 GitHub Actions 部署日志末尾或 Cloudflare Dashboard → **Workers & Pages** 复制新站点的实际地址（`https://<worker>.<subdomain>.workers.dev`），访问 `https://<worker>.<subdomain>.workers.dev/admin/setup` 按引导完成管理员账号与站点基础信息初始化。
2. 如果旧站包含图片且希望在导入时自动转存到新站媒体库，建议先在 **站点设置 → 媒体存储**（或 Worker 的 `MEDIA_BUCKET` R2 绑定）配置好新站的对象存储。
3. 进入管理后台左侧的 **内容导入**（`/admin/import`），切换到 **Rin 备份包 (.zip)** 选项卡。
4. 选择导入后的目标语言（默认跟随站点主语言），并按需勾选要导入的内容范围，上传从 `v0.3.2` 导出的 `.zip` 备份包，点击 **开始导入**。

导入器会自动识别 `rin-export-v2`（同时兼容 `rin-export-v1`）并处理以下内容：

- **文章与页面**：保留标题、正文、摘要、Slug、别名、发布时间、草稿状态与置顶/列表状态；历史页面路径也会被自动保留。
- **标签**：自动提取文章关联的标签并建立映射关系。
- **相对路径图片与媒体**：自动上传归档内嵌的图片资源到新站媒体存储，并重写正文与封面中的图片链接。
- **动态（Moments）**：导入全部历史短动态与时间线。
- **友链（Friends）**：导入友链列表及站点描述、头像信息。
- **评论（Comments）**：导入文章评论及嵌套回复关系。

导入完成后，页面会展示文章、动态、友链、评论、图片与跳过项的汇总统计。对于重复执行导入的已有内容，导入器会自动去重跳过。

## 迁移后核验与切换

1. **核对内容与链接**：依次预览首页、文章详情页、标签页、归档页、动态页、友链页与搜索结果，确认正文排版、图片加载与历史文章 URL 均正常。
2. **配置站点时区与导航菜单**：进入 **站点设置** 检查站点时区（用于归档日期与统计展示），并在 **导航菜单** 中按需调整顶部导航项与外部链接。
3. **选择发布频道**：在模板仓库的 **Actions → Variables** 中确认 `RIN_VERSION`（推荐生产站点使用 `release`，也可按需选择 `rc`、`alpha` 或 `nightly`）。
4. **切换自定义域名**：验证无误后，将旧站域名从旧 Worker 解绑，再绑定到新的 Rin v1 站点（若需开启 [静态页面加速](../r2-mirror.md)，在仓库 Variables 中设置 `SITE_DOMAIN=blog.example.com` 并重新部署后点击 **立即生成静态缓存**）。
5. **更新第三方回调与集成地址**：切换域名后，请同步更新外部服务配置：
   - **GitHub OAuth App**：将 **Authorization callback URL** 更新为 `https://blog.example.com/api/v1/auth/oauth/github/callback`（Homepage URL 为 `https://blog.example.com`）。
   - **Cloudflare Turnstile**：确认允许的域名列表包含 `blog.example.com`。
   - **AI 客户端 / MCP**：将 MCP 服务地址配置为 `https://blog.example.com/api/mcp`（配合新站签发的 `rin_pat_*` 令牌）。
6. **下线旧站资源**：域名稳定运行一段时间后，再按需归档或清理旧版 v0 的 Worker 与数据库。

## 版本主要变化

| 维度 | Rin v0.3.x（`legacy`） | Rin v1（`main`） |
| :--- | :--- | :--- |
| 官方部署方式 | Fork 主仓库并同步源码 | 使用 `openRin/rin-template` 轻量模板仓库 |
| 升级方式 | 手动合并上游分支提交 | 通过 `RIN_VERSION` 跟随 `release` / `rc` / `alpha` / `nightly` 频道 |
| 渲染架构 | 客户端 SPA 为主 | 边缘 Sync Micro-JSX SSR + 零 Vue Islands + 可选静态页面加速 |
| 后台任务 | 请求内异步执行 | Cloudflare Queues（`TASK_QUEUE`，Free Tier 10ms CPU 预算友好） |
| 模块与主题 | 单体耦合功能 | 插件微内核 + 独立主题与社区插件生态（`RIN_PLUGINS`） |
| 备份格式 | 旧版导出（`v0.3.2` 起支持 `rin-export-v2`） | Workers 原生 ZIP 流式导入导出（`rin-export-v2`） |
| 多语言与内容 | 单语言为主 | 原生多语言文章、界面本地化与自由导航菜单 |
