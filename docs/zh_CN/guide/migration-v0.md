# 从 Rin v0.3.x 迁移

如果你正在运行旧版 Rin v0（已归档至 `legacy` 分支并冻结于 `v0.3.2`），可以通过官方归档导出与导入流程平滑升级到 Rin v1。整个过程会在全新的 Worker 与 D1 数据库中完成，迁移期间不会影响正在运行的旧站。

## 迁移前准备

1. **先将旧站升级到 `v0.3.2`**：[`v0.3.2`](https://github.com/openRin/Rin/releases/tag/v0.3.2) 是 `legacy` 分支的最终归档版本，内置面向 v1 的 `rin-export-v2` 完整 `.zip` 导出能力。若旧站停留在更早版本，请先同步 `legacy` 分支至 `v0.3.2` 并部署一次。
2. **记录现有配置**：记下自定义域名、媒体存储配置（R2 或 S3）以及第三方集成信息（如 GitHub OAuth、Turnstile、通知 Webhook），方便迁移后补齐。
3. **规划独立资源名**：为新站点准备独立的 Worker、D1 数据库与队列名称，避免与旧站资源冲突。

## 导出旧站备份

1. 登录已升级至 `v0.3.2` 的旧版 Rin 管理后台。
2. 进入 **站点设置**，找到数据导出入口，导出完整的 `.zip` 备份包（`rin-export-v2` 格式）。
3. 将生成的 `.zip` 文件下载到本地并妥善保存。

> [!TIP]
> 在新站点验证完成并切换域名之前，请不要删除旧站的 Worker、D1 数据库或 R2 存储桶。旧站可继续正常对外服务，作为零风险回退保障。

## 部署全新的 Rin v1 站点

请按 [快速开始](./quick-start.md) 的向导基于 [`openRin/rin-template`](https://github.com/openRin/rin-template) 创建并部署一个全新的 Rin v1 站点（默认跟随稳定的 `release` 频道）。部署时请确保使用与旧站不同的 Worker、D1 数据库与队列名称，权限细节与可选静态页面加速见 [部署指南](./deploy.md)。

## 初始化并导入备份

1. 从部署日志末尾或 Cloudflare Dashboard → **Workers & Pages** 复制新站点地址（`https://<worker>.<subdomain>.workers.dev`），访问 `/admin/setup` 完成管理员账号与基础信息初始化。
2. 若备份内含图片且希望导入时自动转存，请先在 **站点设置 → 媒体存储**（或 Worker 的 `MEDIA_BUCKET` R2 绑定）配置好新站对象存储。
3. 进入管理后台 **内容导入**（`/admin/import`），切换到 **Rin 备份包 (.zip)** 选项卡。
4. 选择目标语言、勾选要导入的内容范围，上传从 `v0.3.2` 导出的 `.zip` 备份包并点击 **开始导入**。

导入器会自动识别 `rin-export-v2`（同时兼容 `rin-export-v1`）并还原以下内容：

- **文章与页面**：保留标题、正文、摘要、链接标识、别名、发布时间、草稿与置顶状态，并保留历史页面路径。
- **标签**：自动提取文章关联标签并建立映射。
- **内嵌图片与媒体**：自动上传归档内嵌图片到新站媒体存储，并重写正文与封面链接。
- **动态、友链与评论**：完整导入历史短动态、友链列表与嵌套评论关系。

导入完成后会显示各类内容的导入与跳过统计；重复执行导入时会自动去重跳过已有内容。

## 迁移后核验与切换

1. **核对内容与链接**：依次预览首页、文章详情页、标签页、归档页、动态页、友链页与搜索结果，确认排版、图片与历史 URL 均正常。
2. **检查时区与导航**：在 **站点设置** 中确认站点时区，并在 **导航菜单** 中按需调整顶部导航与外部链接。
3. **确认发布频道**：在模板仓库 **Actions → Variables** 中确认 `RIN_VERSION`（生产站点推荐 `release`）。
4. **切换自定义域名**：验证无误后将旧域名从旧 Worker 解绑，再绑定到新的 Rin v1 站点（若需开启 [静态页面加速](../r2-mirror.md)，设置 `SITE_DOMAIN=blog.example.com` 并重新部署后点击 **立即生成静态缓存**）。
5. **更新第三方回调与集成地址**：
   - **GitHub OAuth App**：将 **Authorization callback URL** 更新为 `https://blog.example.com/api/v1/auth/oauth/github/callback`。
   - **Cloudflare Turnstile**：确认允许域名列表包含 `blog.example.com`。
   - **AI 客户端 / MCP**：将服务地址设为 `https://blog.example.com/api/mcp`（使用新站签发的 `rin_pat_*` 令牌）。
6. **下线旧站资源**：域名稳定运行一段时间后，再按需归档或清理旧版 v0 资源。

## 版本主要变化

| 维度 | Rin v0.3.x（`legacy`） | Rin v1（`main`） |
| :--- | :--- | :--- |
| 官方部署方式 | Fork 主仓库并同步源码 | 使用 `openRin/rin-template` 轻量模板仓库 |
| 升级方式 | 手动合并上游分支提交 | 通过 `RIN_VERSION` 跟随 `release` / `nightly` 频道（历史 `rc`、`alpha` 自动映射到 `release`） |
| 渲染架构 | 客户端 SPA 为主 | 边缘 SSR + 局部交互岛屿 + 可选静态页面加速 |
| 后台任务 | 请求内异步执行 | Cloudflare Queues（免费版 10ms CPU 预算友好） |
| 模块与主题 | 单体耦合功能 | 插件微内核 + 独立主题与扩展生态 |
| 备份格式 | 旧版导出（`v0.3.2` 起支持 `rin-export-v2`） | Workers 原生 ZIP 流式导入导出（`rin-export-v2`） |
| 多语言与内容 | 单语言为主 | 原生多语言文章、界面本地化与自由导航菜单 |
