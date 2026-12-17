# 安装与管理插件

Rin 的插件和主题会在 `bun run build` 时静态打包进项目，运行时不需要额外下载。如果你没有配置任何社区插件，Rin 不会发起额外的网络请求，也不会增加产物体积。

## 安装方式

### 在管理后台管理（GitHub App）

1. 打开 **管理后台 → 功能模块**，点击 **创建 GitHub App** 并授权安装到你的 Rin 仓库。
2. 在插件列表中填入仓库地址，例如 `openRin/theme-shiue#main`。
3. 点击 **立即部署**，后台会自动更新环境变量并触发 GitHub Actions 重新构建部署。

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

### 裁剪与按需启用内置插件

`plugins/*` 中包含 18 个默认打包的内置插件，以及默认**不安装**的可选内置插件（例如 `db-migrator`）。

若要启用可选内置插件，请在 `RIN_PLUGINS` 中显式添加 `builtin:<id>`：

```bash
RIN_PLUGINS="builtin:db-migrator" bun run build
```

如果你希望完全自定义构建期打包的内置插件子集，可以显式设置 `RIN_BUILTIN_PLUGINS`：

```bash
RIN_BUILTIN_PLUGINS="admin-console,auth,entries,media,renderer-jsx,themes,modules" bun run build
```

如果希望按产品形态一键切换内置插件组合，可以使用构建期 `RIN_PROFILE` 变量：

```bash
# 默认博客形态（18 个博客内置插件）
bun run build

# Edge Status & Alert Desk 形态（零博客插件）
RIN_PROFILE=status bun run build
```

## 可用插件列表

### 核心内置插件（强制锁定，始终打包）

| 插件 ID | 说明 |
| :--- | :--- |
| `admin-console` | 管理后台仪表盘、全局系统通知、基础站点设置与 R2 缓存策略 |
| `auth` | 用户认证、会话、API 令牌、GitHub OAuth 与角色权限 |
| `entries` | 文章与页面管理、多语言版本及 Queue 异步编译 |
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

### 按需启用官方内置插件

以下插件位于 `plugins/*`，**默认构建不会安装**，需在构建环境变量 `RIN_PLUGINS` 中显式配置 `builtin:<id>`（或在 `RIN_BUILTIN_PLUGINS` 中包含该 ID）：

| 插件 ID | 配置写法 | 说明 |
| :--- | :--- | :--- |
| `db-migrator` | `builtin:db-migrator` | D1 数据库跨区迁移插件（需绑定两个 D1 数据库与 `TASK_QUEUE`） |
| `monitors` | `builtin:monitors` | 服务可用性拨测、`Cron + Queue` 定时巡检与 MCP 工具（`RIN_PROFILE=status`） |
| `incidents` | `builtin:incidents` | 故障单流转、自动建单与入站告警邮件解析（`RIN_PROFILE=status`） |
| `status-page` | `builtin:status-page` | 公开状态页、故障时间线、`status:pulse` 实时片段与 SVG 状态徽章（`RIN_PROFILE=status`） |
| `alert-webhooks` | `builtin:alert-webhooks` | 基于事件总线的 HMAC 签名告警 Webhook 投递与审计日志（`RIN_PROFILE=status`） |

### 官方扩展主题与外部插件

| 配置写法 | 说明 |
| :--- | :--- |
| `openRin/theme-shiue#main` | Shiue 社区主题 |
| `openRin/plugin-demo-mode` | 只读演示沙盒模式与示例数据播种 |
| `openRin/plugin-mailbox` | 接入 Cloudflare Email Routing 的管理员三栏邮箱收件箱 |

## 开发插件或主题

如果你想编写自己的插件或主题，可以继续阅读以下文档：

- [插件架构与清单（`rin-plugin.json`）](../plugins/overview.md)：清单格式、入口划分以及禁用和彻底清理机制。
- [主题开发指南](../plugins/theme-development.md)：主题目录结构、页面组件、插槽和样式规范。
- [功能插件开发指南](../plugins/module-development.md)：服务端路由、KV 存储、MCP 工具和数据库迁移。
- [管理后台扩展](../plugins/admin-extensions.md)：声明式 CRUD 资源和自定义 Vue 扩展。
- [本地调试、测试与发布](../plugins/testing-and-publishing.md)：使用 `local:` 联调与单元测试示例。

### 最小插件示例

```bash
bun add -D @openrin/plugin-kernel @openrin/contracts @openrin/theme-sdk
```

清单文件 `rin-plugin.json`：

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
