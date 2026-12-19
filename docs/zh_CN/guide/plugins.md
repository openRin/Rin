# 安装与管理插件

Rin 的插件和主题会在 `bun run build` 时静态打包进项目，运行时不需要额外下载。如果你没有配置任何社区插件，Rin 不会发起额外的网络请求，也不会增加产物体积。

## 安装方式

### 在管理后台管理（GitHub App）

1. 打开 **管理后台 → 功能模块**，切换到 **部署与更新** 标签页（与 **内置模块**、**社区扩展** 并列），点击 **创建 GitHub App** 并授权安装到你的 Rin 仓库。
2. 在插件列表中填入仓库地址，例如 `openRin/theme-shiue#main`，也可在同一标签页中切换发布频道（`release` / `rc` / `alpha` / `nightly` / 源码构建 `dev`）。
3. 点击 **立即部署**，后台会自动更新仓库变量并触发 GitHub Actions 重新构建部署。

> [!WARNING]
> 在 **部署与更新** 中切换至源码构建的 `dev` 频道（直接构建 `openRin/Rin` 与 `openRin/sdk` 的 `main` 分支）前，请务必先导出 `.zip` 归档或备份 D1 数据库；`dev` 频道包含未定稿变更，不建议用于生产站点。

### 手动配置 `RIN_PLUGINS`

你也可以在构建环境变量中配置 `RIN_PLUGINS`，支持换行、逗号或空格分隔，`#` 开头为注释：

```env
RIN_PLUGINS="
  openRin/theme-shiue#main
  https://github.com/owner/rin-plugin-guestbook@v1.0.0
  https://github.com/owner/monorepo/tree/main/packages/my-plugin
"
```

如果需要拉取私有仓库，在构建环境中提供 `GITHUB_TOKEN` 即可。本地开发调试时，可以直接指向本地相对目录：

```bash
RIN_PLUGINS="local:./my-plugin" bun run build
```

### 裁剪内置插件

Rin 默认打包 21 个内置插件（9 个来自 `openRin/sdk` 的平台通用插件 + 12 个博客内置插件）以及 `classic` 主题；它们与 `@openrin/preset-blog` 均已作为 `@openrin/*` npm 包同步发布至 `release`、`rc`、`alpha` 与 `nightly` 四个 npm 频道，此外在 `RIN_VERSION` 与后台 **部署与更新** 标签页中还支持选择由 CI 直接从 `main` 分支源码构建的 `dev` 频道（不发布至 npm）。

在官方模板仓库（`openRin/rin-template`，仅安装 `@openrin/preset-blog`）中，可以在 `rin.config.ts` 里调用 `defineBlogAppConfig({ plugins: [...] })` 覆写插件列表；在源码贡献环境或 CI 中也可以显式设置 `RIN_BUILTIN_PLUGINS` 裁剪内置插件：

```bash
RIN_BUILTIN_PLUGINS="admin-console,auth,entries,media,renderer-jsx,themes,modules" bun run build
```

## 可用插件列表

### 核心内置插件（强制锁定，始终打包）

| 插件 ID | 说明 |
| :--- | :--- |
| `admin-console` | 管理后台仪表盘、全局系统通知、基础站点设置与 R2 缓存策略 |
| `auth` | 用户认证、会话、API 令牌、GitHub OAuth 与角色权限 |
| `entries` | 统一多语言文章管理（兼容历史页面路径）及 Queue 异步编译 |
| `renderer-jsx` | 边缘端 SSR JSX 渲染器与 Live Islands 运行时 |
| `modules` | 功能模块启停、插件配置、数据清理与 GitHub App 部署面板 |

### 默认打包的内置插件

| 插件 ID | 默认运行时状态 | 说明 |
| :--- | :--- | :--- |
| `themes` | 启用 | 主题注册表、主题配置与外观切换（支持启用/停用主题） |
| `media` | 启用 | 媒体库、R2/S3 签名直传、存量 URL 重写与多规格图片变体 |
| `tags` | 启用 | 文章标签、标签云目录与按标签筛选 |
| `comments` | 启用 | 嵌套评论、审核流与 Turnstile 验证 |
| `search` | 启用 | 基于 D1 FTS5 的多语言全文搜索 |
| `moments` | 启用 | 轻量动态与短内容信息流 |
| `friends` | 启用 | 友链展示、自助申请与 Cron 定时健康检查 |
| `analytics` | 启用 | 隐私友好的 PV 计数与 HyperLogLog UV 统计 |
| `analytics-insights` | 启用 | 访问与评论时序堆叠图表及分层自动压缩 |
| `ai-summary` | 关闭 | 兼容 OpenAI 的 AI 摘要与 Queue 批量翻译 |
| `importer` | 启用 | Markdown、WordPress XML 与 Rin `.zip` 备份导入导出 |
| `notifications` | 启用 | 统一通知中心（支持 Webhook、Resend 与 Cloudflare 邮件发送及插件扩展） |
| `mcp` | 启用 | 内置 Streamable HTTP MCP 服务端（`/api/mcp`） |
| `r2-mirror` | 启用 | 将公开页面预渲染为静态 HTML 存入 Cloudflare R2，实现静态页面加速与缓存策略管理 |

> [!NOTE]
> Edge Status 状态监控套件（`monitors`、`incidents`、`status-page`、`theme-status`）已拆分至独立仓库 [`openRin/stats`](https://github.com/openRin/stats) 维护。

### 官方扩展主题与独立插件

| 配置写法 | 说明 |
| :--- | :--- |
| `openRin/theme-shiue#main` | Shiue 社区主题 |
| `openRin/plugin-db-migrator#main` | D1 数据库跨区迁移官方独立插件（需绑定两个 D1 数据库与 `TASK_QUEUE`） |
| `openRin/plugin-demo-mode` | 只读演示沙盒模式与示例数据播种 |
| `openRin/plugin-mailbox` | 接入 Cloudflare Email Routing 的管理员三栏邮箱收件箱 |
| `openRin/plugin-entry-notice` | 文章或独立页面末尾的可自定义版权与内容声明 |
| `openRin/plugin-shortlinks` | 边缘短链（`/go/:code`、`/s/:code`），带原子点击计数、过期管理与 MCP 工具 |
| `openRin/plugin-reactions` | 轻量文章表情互动与赞赏胶囊栏（含极客互动/投喂小鱼干等预设），零额外 D1 RTT |
| `openRin/plugin-friend-circle` | 友链朋友圈 RSS/Atom/JSON Feed 聚合时间线、定时抓取与「随机逛邻居」传送门 |
| `openRin/plugin-media-shelf` | 书影音与追番墙（`/shelf`），支持海报进度卡、可选 Bangumi 公开收藏同步与 MCP 工具 |

## 开发插件或主题

如果你想编写自己的插件或主题，可以继续阅读以下文档：

- [插件架构与清单（`rin.plugin.json`）](../plugins/overview.md)：清单格式、入口划分以及禁用和彻底清理机制。
- [主题开发指南](../plugins/theme-development.md)：主题目录结构、页面组件、插槽和样式规范。
- [功能插件开发指南](../plugins/module-development.md)：服务端路由、KV 存储、MCP 工具和数据库迁移。
- [管理后台扩展](../plugins/admin-extensions.md)：声明式 CRUD 资源和自定义 Vue 扩展。
- [本地调试、测试与发布](../plugins/testing-and-publishing.md)：使用 `local:` 联调与单元测试示例。

### 最小插件示例

```bash
bun add -D @openrin/plugin-kernel @openrin/contracts @openrin/theme-sdk
```

清单文件 `rin.plugin.json`：

```json
{
  "manifestVersion": 2,
  "id": "hello-plugin",
  "kind": "plugin",
  "name": "Hello Plugin",
  "version": "1.0.0",
  "server": "./src/server.ts"
}
```

服务端入口 `src/server.ts`：

```ts
import { Router } from "@openrin/contracts/router";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";

export default defineServerPlugin({
  id: "hello-plugin",
  inject: ["router"],
  apply(ctx) {
    const router = ctx.require("router");
    const app = new Router();
    app.get("/ping", (c) => c.json({ ok: true }));
    ctx.onDispose(router.route("/v1/plugins/hello-plugin", app));
  },
});
```
