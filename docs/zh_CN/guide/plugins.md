# 安装与管理插件

Rin 的插件与主题会在构建时静态打包进站点，运行时无需额外下载。未启用社区插件时，不会发起任何额外网络请求，也不会增加产物体积。

## 安装方式

### 在管理后台管理

1. 打开 **管理后台 → 功能模块**，切换到 **部署与更新** 标签页，点击 **创建 GitHub App** 并授权安装到你的 Rin 仓库。
2. 在插件列表中填入仓库地址（例如 `openRin/theme-shiue#main`），也可在同一页面切换发布频道（`release` / `nightly` / 源码构建 `dev`；历史 `rc`、`alpha` 自动映射到 `release`）。
3. 点击 **立即部署**，后台会自动更新仓库变量并触发 GitHub Actions 重新构建部署。

![功能模块与依赖管理页面](/screenshots/admin-modules.webp)

> [!WARNING]
> 切换至源码构建的 `dev` 频道（直接构建 `main` 分支）前，请务必先导出 `.zip` 备份或备份 D1 数据库；`dev` 频道不稳定，不建议用于生产站点。

### 手动配置外部插件

也可以在构建环境变量 `RIN_PLUGINS` 中列出仓库地址（支持换行、逗号或空格分隔，`#` 开头为注释）：

```env
RIN_PLUGINS="
  openRin/theme-shiue#main
  https://github.com/owner/rin-plugin-guestbook@v1.0.0
  https://github.com/owner/monorepo/tree/main/packages/my-plugin
"
```

拉取私有仓库时在构建环境提供 `GITHUB_TOKEN` 即可；本地联调可直接指向相对目录：

```bash
RIN_PLUGINS="local:./my-plugin" bun run build
```

<details>
<summary>裁剪内置插件</summary>

Rin 默认打包 **23 个内置插件**（9 个来自 `openRin/sdk` 的平台核心插件 + 14 个内置博客插件）以及默认 `classic` 主题，并与 `@openrin/preset-blog` 一同发布至 `release` 与 `nightly` 两个主 npm 频道（`rc`、`alpha` 保留为单调同步的 `release` 兼容别名，`dev` 仅由 CI 从 `main` 源码构建）。

- 在官方模板仓库（`openRin/rin-template`）中，可在 `rin.config.ts` 调用 `defineBlogAppConfig({ plugins: [...] })` 自定义打包列表。
- 在源码贡献环境或 CI 中，可通过 `RIN_BUILTIN_PLUGINS` 覆盖默认列表：

```bash
RIN_BUILTIN_PLUGINS="admin-console,auth,entries,media,renderer-jsx,themes,modules" bun run build
```

</details>

## 可用插件列表

### 平台核心插件（9 个）

由 `openRin/sdk` 提供的通用边缘平台插件（其中 `admin-console`、`auth`、`renderer-jsx`、`modules` 为锁定核心插件）：

| 插件 ID | 锁定 | 默认状态 | 说明 |
| :--- | :---: | :---: | :--- |
| [`admin-console`](/sdk/plugins/admin-console) | 是 | 启用 | 管理后台仪表盘、全局通知提示与基础站点设置 |
| [`auth`](/sdk/plugins/auth) | 是 | 启用 | 用户认证、会话、API 令牌与角色权限 |
| [`renderer-jsx`](/sdk/plugins/renderer-jsx) | 是 | 启用 | 边缘端 SSR JSX 渲染器与 Live Islands 运行时 |
| [`modules`](/sdk/plugins/modules) | 是 | 启用 | 功能模块启停、插件配置、数据清理与 GitHub App 部署面板 |
| [`themes`](/sdk/plugins/themes) | 否 | 启用 | 主题注册表、外观参数与主题切换 |
| [`notifications`](/sdk/plugins/notifications) | 否 | 启用 | 统一通知中心（Webhook、Resend 与 Cloudflare 邮件发送） |
| [`mcp`](/sdk/plugins/mcp) | 否 | 启用 | 内置 Streamable HTTP MCP 服务端（`/api/mcp`） |

> 通用 OAuth2 / OIDC 登录（[`plugin-oauth-oidc`](/ecosystem/plugin-oauth-oidc)）与 Cloudflare Turnstile 人机验证（[`plugin-turnstile`](/ecosystem/plugin-turnstile)）为独立官方插件，可通过 `RIN_PLUGINS` 按需安装。

### 内置博客插件（14 个）

位于 `openRin/Rin` `plugins/*` 的博客业务插件（其中 `entries` 为锁定核心插件）：

| 插件 ID | 锁定 | 默认状态 | 说明 |
| :--- | :---: | :---: | :--- |
| [`entries`](../catalog/entries.md) | 是 | 启用 | 统一多语言文章管理（兼容历史页面路径）、异步编译与订阅源 |
| [`media`](../catalog/media.md) | 否 | 启用 | 媒体库、R2/S3 签名直传、存量 URL 重写与多规格变体 |
| [`tags`](../catalog/tags.md) | 否 | 启用 | 文章标签、标签云目录与按标签筛选 |
| [`categories`](../catalog/categories.md) | 否 | 关闭 | 可选多级树形文章分类、祖先面包屑与子分类文章聚合 |
| `revisions` | 否 | 关闭 | 可选文章历史版本快照、差异对比与一键无损回滚 |
| [`comments`](../catalog/comments.md) | 否 | 启用 | 嵌套评论、审核流、读者邮件提醒与 Turnstile 防护 |
| [`search`](../catalog/search.md) | 否 | 启用 | 基于 D1 FTS5 的多语言全文搜索 |
| [`moments`](../catalog/moments.md) | 否 | 启用 | 轻量动态与短内容信息流 |
| [`friends`](../catalog/friends.md) | 否 | 启用 | 友链展示、自助申请、头像本地化与定时健康检查 |
| [`analytics`](../catalog/analytics.md) | 否 | 启用 | 隐私友好的 PV 计数与 HyperLogLog UV 统计 |
| [`analytics-insights`](../catalog/analytics-insights.md) | 否 | 启用 | 访问与评论时序堆叠图表及分层自动压缩 |
| [`ai-summary`](../catalog/ai-summary.md) | 否 | 关闭 | 兼容 OpenAI / Workers AI 的文章摘要与批量翻译 |
| [`importer`](../catalog/importer.md) | 否 | 启用 | Markdown、WordPress XML 与 Rin `.zip` 备份导入导出 |
| [`r2-mirror`](../catalog/r2-mirror.md) | 否 | 启用 | 静态页面加速与静态缓存策略管理 |

> [!NOTE]
> Edge Status 状态监控套件（`monitors`、`incidents`、`status-page`、`theme-status`）已拆分至独立仓库 [`openRin/stats`](https://github.com/openRin/stats) 维护。

### 官方扩展主题与独立插件

| 配置写法 | 说明 |
| :--- | :--- |
| `openRin/theme-shiue#main` | Shiue 社区主题 |
| `openRin/plugin-db-migrator#main` | D1 数据库跨区迁移官方独立插件（需绑定两个 D1 数据库与 `TASK_QUEUE`） |
| `openRin/plugin-demo-mode` | 只读演示沙箱模式与示例数据播种 |
| `openRin/plugin-mailbox` | 接入 Cloudflare Email Routing 的管理员三栏邮箱收件箱 |
| `openRin/plugin-entry-notice` | 文章或独立页面末尾的可自定义版权与内容声明 |
| `openRin/plugin-shortlinks` | 边缘短链（`/go/:code`、`/s/:code`），带原子点击计数、过期管理与 MCP 工具 |
| `openRin/plugin-reactions` | 轻量文章表情互动与赞赏胶囊栏（含极客互动/投喂小鱼干等预设），零额外 D1 RTT |
| `openRin/plugin-friend-circle` | 友链朋友圈 RSS/Atom/JSON Feed 聚合时间线、定时抓取与「随机逛邻居」传送门 |
| `openRin/plugin-media-shelf` | 书影音与追番墙（`/shelf`），支持海报进度卡、可选 Bangumi 公开收藏同步与 MCP 工具 |
| `openRin/plugin-guestbook` | 留言板与弹幕墙（`/guestbook`），支持心情贴纸、站长回复、可选先审后发、Turnstile 与静态镜像实时注水 |
| `openRin/plugin-now` | IndieWeb 近况与装备清单（`/now`、`/uses`），零客户端 JS 纯 SSR、快照自动归档与 MCP 工具 |
| `openRin/plugin-blog-cards` | 边缘动态 SVG 博客名片与徽章（`/cards/*.svg`），4 套主题、严格 XML 转义、后台实时预览工作台 |
| `openRin/plugin-polls` | 文章互动投票（`slots.afterProse` + `/polls`），支持单选/多选、截止时间、SHA-256 去重与静态镜像实时注水 |
| `openRin/plugin-downloads` | 资源下载面板（`slots.afterProse` + `/downloads`），支持多镜像链接、一键复制提取码、实时下载计数与静态镜像实时注水 |
| `openRin/plugin-showcase` | 产品展示与落地页（`/apps` + `/apps/:slug`），支持可选首页接管、多平台下载矢量按钮、截图灯箱、JSON Feed 1.1（`_openrin_product`）导出与 `showcase:after-content` 联动插槽 |
| `openRin/plugin-custom-fields` | 文章自定义字段（全局 Schema + 可选单篇临时 KV），通过 `pluginMeta` 原子保存并支持受保护文章自动隐藏 |
| `openRin/plugin-comment-meta` | 评论者属地、操作系统与浏览器展示（前台绝不暴露 IP），后台可选三档 IP 留存策略、GDPR 风险提示与一键清理 |

## 开发自定义插件或主题

想编写自己的插件或主题？从 [插件架构与清单](../plugins/overview.md) 开始，内含完整的 `rin.plugin.json` 规范与最小可运行示例：

- [主题开发指南](../plugins/theme-development.md)：目录结构、页面模板、插槽与样式规范。
- [功能模块与服务端](../plugins/module-development.md)：服务端路由、KV 存储、MCP 工具与数据库迁移。
- [管理后台扩展](../plugins/admin-extensions.md)：声明式 CRUD 资源与自定义 Vue 扩展。
- [调试、测试与发布](../plugins/testing-and-publishing.md)：使用 `local:` 联调与单元测试。
