# 插件架构与清单

Rin 的插件在构建期按目标环境拆分并静态打包，运行时可随时启用、禁用或彻底清理数据。未安装任何社区插件时，不会发起额外网络请求，也不会增加产物体积。

- 新手建议先了解 [OpenRin SDK 总览](/sdk/overview)，再按下方 4 步路线开发。
- 实战代码：[插件开发实战示例](./examples.md) · 避坑清单：[插件最佳实践与陷阱](./best-practices.md)

## 插件分层总览

所有内置插件与社区/官方独立插件共用同一套 `manifestVersion: 2` 规范、DI 容器与 D1 数据隔离机制：

| 层级 | 数量 | 位置 | 文档入口 |
| :--- | :---: | :--- | :--- |
| **平台通用插件** | 9 | `openRin/sdk`（`@openrin/plugin-*`），含核心锁定：`admin-console`、`auth`、`renderer-jsx`、`modules` | [平台核心插件](/sdk/plugins) |
| **博客业务插件** | 14 | `openRin/Rin`（`plugins/*`），含核心锁定：`entries` | [博客插件与主题目录](../catalog/index.md) |
| **官方独立扩展** | 按需 | 独立仓库（如 `plugin-mailbox`、`plugin-demo-mode`、`plugin-db-migrator`、`theme-shiue`） | [官方扩展生态](/ecosystem/plugin-mailbox) |

## 4 步开发路线图

1. **定义清单**：编写 `rin.plugin.json`（`manifestVersion: 2`），声明入口与 `serverCapabilities`。
2. **编写入口**：按运行时拆分 `src/server.ts`（[功能模块与服务端](./module-development.md)）、`src/ssr.tsx`、`src/admin.ts`（[管理后台扩展](./admin-extensions.md)）或主题 `src/index.ts`（[主题开发指南](./theme-development.md)）。
3. **本地联调与测试**：通过 `RIN_PLUGINS="local:../my-plugin" bun run dev` 热调试，并用 `bun test` 验证（[调试、测试与发布](./testing-and-publishing.md)）。
4. **发布与安装**：推送 GitHub 并打 Tag，通过 `owner/repo@v1.0.0` 或后台插件市场安装。

## 源码目录与 API 路由约定

```text
plugins/<id>/
├── rin.plugin.json        # manifestVersion: 2 清单与 serverCapabilities 声明
├── package.json
└── src/
    ├── server.ts          # 服务端入口（defineServerPlugin）
    ├── migrations.ts      # D1 SQL 迁移数组（PluginMigration[]）
    ├── config.ts          # 可选：后台自动生成表单的 PluginConfigSchema
    ├── ssr.tsx            # SSR 页面、导航、插槽、Live Fragment 与 Page Batch 扩展
    ├── admin.ts           # Vue 3 管理后台入口（defineAdminPlugin）
    ├── island.ts          # 零 Vue 客户端交互岛（@openrin/ui/dom）
    └── i18n/              # 插件内聚多语言词典（zh-CN / zh-TW / en / ja）
```

> **路由挂载前缀**：在 `serverCapabilities.routes` 与 `router.route` / `router.lazy` 中声明的路径均以 `/v1/...` 开头（如 `/v1/entries`）；`@openrin/web-host` 对外统一挂载在 `/api` 前缀下，因此浏览器实际请求的 URL 为 `/api/v1/...`。

## 构建期拆分与运行时生命周期

`bun run build`（`openrin sync`）会校验 `rin.plugin.json` 并生成 `.rin/generated/*`，将 `server`、`ssr`、`admin`、`islands`、`styles`、`migrations` 分别打包，并根据 `serverCapabilities` 生成 AOT 按需激活分发表：

```mermaid
stateDiagram-v2
  [*] --> Registered: "构建期静态注册"
  Registered --> Active: "启用且命中 AOT 路由/事件/Queue/Cron"
  Active --> Disabled: "后台禁用 -> LIFO 执行 onDispose / onDeactivate"
  Disabled --> Active: "重新启用 (保留历史表与 KV)"
  Disabled --> Purged: "后台 Purge -> onUninstall + 删除表/KV/配置/迁移"
  Purged --> [*]
```

- **依赖注入**：强依赖写在顶层 `inject: { required: [...] }`，协作型可选依赖写在 `optional` 或 `apply` 内的 `ctx.inject([...], cb)` 中。
- **彻底清理（Purge）**：触发 `onUninstall({ db, kv })`，随后宿主自动删除该插件的 `ownedTables`、KV 数据、配置与迁移记录。

## 清单文件：`rin.plugin.json`（Manifest v2 SSOT）

### 功能插件示例（`kind: "plugin"`）

```json
{
  "manifestVersion": 2,
  "id": "guestbook",
  "kind": "plugin",
  "name": "Guestbook",
  "description": "Community visitor guestbook powered by D1 & MCP",
  "version": "1.0.0",
  "server": "./src/server.ts",
  "ssr": "./src/ssr.tsx",
  "admin": "./src/admin.ts",
  "configSchema": "./src/config.ts",
  "migrations": "./src/migrations.ts",
  "islands": { "GuestbookForm": "./src/island.ts" },
  "styles": "./src/styles/guestbook.less",
  "defaultEnabled": true,
  "locked": false,
  "serverCapabilities": {
    "routes": ["/v1/guestbook"],
    "publicReadRoutes": ["/v1/guestbook"],
    "events": ["admin:settings-sections"],
    "services": ["mcp", "resources"],
    "providesServices": [],
    "requiresServices": [],
    "bindings": []
  },
  "i18n": {
    "zh-CN": { "name": "留言板", "description": "基于 D1 与 MCP 的访客留言板" }
  }
}
```

### 主题插件示例（`kind: "theme"`）

```json
{
  "manifestVersion": 2,
  "id": "shiue",
  "kind": "theme",
  "name": "Shiue",
  "version": "1.0.0",
  "entry": "./src/index.ts",
  "meta": "./src/meta.ts",
  "styles": "./src/styles/theme.less"
}
```

### 核心字段速查

| 字段 | 说明 |
| :--- | :--- |
| `manifestVersion` | 必填，固定填 `2` |
| `id` / `kind` / `name` | 唯一 ID（`^[a-z0-9][a-z0-9-]{1,48}$`）、类型（`"plugin"` 或 `"theme"`）与显示名 |
| `server` / `ssr` / `admin` | 服务端、SSR、管理后台入口（`kind: "plugin"`） |
| `configSchema` / `migrations` / `islands` / `styles` | 自动配置表单、D1 迁移、零 Vue 交互岛与 `.less` 样式入口 |
| `entry` / `meta` | 主题入口（导出含 `Layout` 的 `RinTheme`）与轻量元数据（`kind: "theme"`） |
| `serverCapabilities.routes` / `publicReadRoutes` | AOT 路由挂载前缀与允许匿名读取的公开前缀 |
| `serverCapabilities.events` / `services` | 订阅的事件与消费的宿主服务（如 `queue`、`cron`、`email`、`mcp`、`resources`） |
| `serverCapabilities.providesServices` | 声明插件对外提供的内核服务名（供其他插件在激活前解析依赖顺序） |
| `serverCapabilities.requiresServices` | 声明前置必需服务名（如 `["turnstile"]`，宿主会先按需激活提供方） |
| `serverCapabilities.bindings` | 声明可选 Cloudflare 绑定（如 `["r2", "images", "ai", "rateLimiter", "analyticsEngine"]`），用于后台健康诊断展示 |
