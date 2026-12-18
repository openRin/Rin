# 插件架构与清单

Rin 的插件在构建期按环境拆分并静态打包进产物里，运行时可以随时启用、禁用或彻底清理数据。如果没有配置任何社区插件，Rin 不会发起额外的网络请求，也不会增加产物体积。

- 实战示例：[插件开发完整示例](./examples.md)
- 工程规范：[插件开发最佳实践与常见陷阱](./best-practices.md)

## 内置插件与社区插件

Rin 默认包含 21 个内置插件（9 个通用平台插件由 `openRin/sdk` 提供：`admin-console`、`auth`、`turnstile`、`oauth-github`、`renderer-jsx`、`themes`、`notifications`、`modules`、`mcp`；12 个博客业务插件位于 `plugins/*`：`entries`、`media`、`tags`、`comments`、`search`、`moments`、`friends`、`analytics`、`analytics-insights`、`ai-summary`、`importer`、`r2-mirror`；其中 `admin-console`、`auth`、`entries`、`renderer-jsx`、`modules` 为核心锁定插件），并与社区/独立官方插件（如 `openRin/plugin-db-migrator`、`openRin/plugin-mailbox`、`openRin/plugin-demo-mode`）共用同一套生命周期和数据隔离机制。社区插件能用到的服务注入、KV 存储、D1 迁移和清理能力，与内置插件完全一致。

## 构建期同步与多目标拆分

每次运行 `bun run build`（或 `bun run plugins:sync`）时，`@openrin/cli` 会读取 `rin.config.ts` 以及 `RIN_BUILTIN_PLUGINS`、`RIN_PLUGINS` 和 `RIN_FORCE_PLUGINS`：

1. 从 GitHub 下载对应仓库的压缩包（私有仓库可配置 `GITHUB_TOKEN`），或直接读取 `local:` / `builtin:` 指定的本地目录。
2. 使用 `RinPluginManifestSchema` 校验每个插件的 `rin.plugin.json`（`manifestVersion: 2`），检查入口文件和插件 ID 是否有冲突。
3. 生成 `.rin/generated/*`，将各插件的 `server`、`ssr`、`admin`、`islands`、`styles` 和 `migrations` 分别打包到 `@openrin/web-host` 与 `@openrin/admin-app` 中，并根据 `serverCapabilities` 生成 AOT（Ahead-of-Time）路由位掩码与事件订阅分发器。

```mermaid
flowchart LR
  ENV["环境变量: RIN_BUILTIN_PLUGINS / RIN_PLUGINS / RIN_FORCE_PLUGINS"] --> SYNC["@openrin/cli (openrin sync)"]
  SYNC --> MANIFEST["校验 rin.plugin.json (manifestVersion: 2)"]
  MANIFEST --> SERVER["server 入口 + migrations + AOT 分发表"]
  MANIFEST --> SSR["ssr 入口 (@openrin/web-host)"]
  MANIFEST --> ADMIN["admin 入口 + configSchema (@openrin/admin-app)"]
  MANIFEST --> ISLANDS["islands 零框架客户端脚本"]
  MANIFEST --> STYLES["styles (.less 样式入口)"]
```

## 运行时生命周期状态机

在 Cloudflare Workers 运行时，`ServerPluginHost` 通过 `@openrin/plugin-kernel` 的 `PluginReconciler` 与 AOT 分发器管理插件状态：

- **已注册（Registered）**：插件清单已编译进构建产物，但若声明了 `serverCapabilities`，冷启动时不会立即加载其代码。
- **已启用 / AOT 激活（Enabled / AOT Activated）**：当请求命中插件声明的路由、事件、Cron 或 Queue 时，按需 `load()` 并运行 `apply(ctx, config)` 注册资源。
- **已禁用（Disabled）**：在后台关闭模块或状态变更时，按注册逆序（LIFO）执行所有 `ctx.onDispose(...)` 回调与 `onDeactivate`，注销路由、事件监听、定时任务、SSR 页面和后台菜单（当前停留在被禁用页面时会自动跳回 `/`），同时完整保留数据库表和 KV 数据，方便随时重新启用。
- **彻底清理（Purged）**：在 **管理后台 → 功能模块** 中对已禁用插件或卸载遗留的孤立数据点击清理，会触发 `onUninstall({ db, kv })` 钩子，随后宿主自动删除该插件的 `ownedTables`、KV 记录、插件配置与迁移记录。

```mermaid
stateDiagram-v2
  [*] --> Registered: "构建期静态注册"
  Registered --> Active: "启用且命中 AOT 路由/事件/Queue/Cron"
  Active --> Disabled: "后台禁用 -> LIFO 执行 onDispose / onDeactivate"
  Disabled --> Active: "重新启用 (保留历史表与 KV)"
  Disabled --> Purged: "后台 Purge -> onUninstall + 删除表/KV/配置/迁移"
  Purged --> [*]
```

## 依赖注入（DI）与能力图谱

`@openrin/plugin-kernel` 提供面向边缘运行时优化的同步/异步混合 DI 容器。插件通过顶层 `inject` 声明强依赖，通过 `apply` 内部的 `ctx.inject([...], cb)` 声明可选依赖（例如可选接入 `mcp` 或 `queue`）：

```mermaid
flowchart LR
  KERNEL["@openrin/plugin-kernel (DI & 事件总线)"]
  KERNEL --> SERVER_SVC["服务端核心服务: router / db / settings / cache / auth"]
  KERNEL --> ASYNC_SVC["异步与扩展服务: queue / cron / email / ai / storage / notifier"]
  KERNEL --> EDGE_SVC["边缘能力服务: resources (@openrin/edge-core/resources) / live (@openrin/edge-core/live)"]
  KERNEL --> SSR_SVC["SSR 服务: ssr / ssrMedia (@openrin/plugin-kernel/ssr)"]
  KERNEL --> ADMIN_SVC["Admin 服务: admin (@openrin/plugin-kernel/admin)"]
  KERNEL -. "可选注入 ctx.inject(['mcp'])" .-> MCP["mcp (McpService)"]
```

## 清单文件：`rin.plugin.json`

功能插件示例（`kind: "plugin"`）：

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
  "migrations": "./migrations.ts",
  "islands": {
    "GuestbookForm": "./src/island.ts"
  },
  "styles": "./src/styles/guestbook.less",
  "defaultEnabled": true,
  "locked": false,
  "serverCapabilities": {
    "routes": ["/v1/guestbook", "/v1/admin/guestbook"],
    "publicReadRoutes": ["/v1/guestbook"],
    "events": ["admin:settings-sections"],
    "services": ["mcp", "resources"]
  },
  "i18n": {
    "zh-CN": {
      "name": "留言板",
      "description": "基于 D1 与 MCP 的访客留言板"
    }
  }
}
```

主题插件示例（`kind: "theme"`）：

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

| 字段 | 说明 |
| :--- | :--- |
| `manifestVersion` | 必填，固定填 `2` |
| `id` / `kind` / `name` | 唯一 ID（`^[a-z0-9][a-z0-9-]{1,48}$`）、类型（`"plugin"` 或 `"theme"`）和显示名称 |
| `server` | 功能插件的服务端入口（`defineServerPlugin`） |
| `ssr` | 功能插件的 SSR 入口（`defineSsrPlugin`） |
| `admin` | 功能插件的管理后台入口（`defineAdminPlugin`） |
| `configSchema` | 自动生成后台配置表单的 Schema（`PluginConfigSchema`） |
| `islands` / `migrations` / `styles` | 客户端交互岛屿映射、D1 SQL 迁移入口、`.less` 样式入口 |
| `serverCapabilities` | AOT 能力声明（`routes`、`publicReadRoutes`、`events`、`services`），用于按需激活插件与放行公开读缓存 |
| `entry` / `meta` | 主题插件入口（导出含 `Layout` 的 `RinTheme`）与主题元数据（`kind: "theme"` 时使用） |

## 延伸阅读

- [功能插件开发指南](./module-development.md)
- [管理后台扩展指南](./admin-extensions.md)
- [主题开发指南](./theme-development.md)
- [插件开发完整示例](./examples.md)
- [插件开发最佳实践与常见陷阱](./best-practices.md)
