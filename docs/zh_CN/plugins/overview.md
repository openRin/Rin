# 插件架构与清单（`rin-plugin.json`）

Rin 把**构建期静态分片打包**和**运行期微内核（`@openrin/plugin-kernel` + `@openrin/edge-core`）**结合在一起：插件开发时按入口拆分，打包时直接编进 Worker，运行时随时开关、热卸载或彻底清理数据。

> [!NOTE]
> 不配置社区插件时，Rin 不会发起任何网络请求，也没有额外体积开销。

---

## 内置与社区完全平等

内核只保留 7 张通用表：`site_settings`、`d1_migrations`、`plugin_kv`、`plugin_tables`、`static_pages`、`static_tag_index`、`static_revalidation_queue`。

基础插件（`auth`、`entries`、`media`、`renderer-jsx`）、10 个功能插件（`tags`、`comments`、`search`、`moments`、`friends`、`analytics`、`analytics-insights`、`ai-summary`、`importer`、`mcp`）以及所有社区插件，都运行在同一套生命周期与清理契约上。

---

## 构建期同步做了什么？

每次运行 `bun run build`（或 `bun run plugins:sync`），`scripts/lib/plugins.ts` 会按 4 步处理 `RIN_PLUGINS` 与 `RIN_FORCE_PLUGINS`：

1. **拉取源码**：下载 GitHub 压缩包到 `.rin-plugins/`（支持 `GITHUB_TOKEN`），或直接复制 `local:` 本地目录。
2. **校验清单**：用 `RinPluginManifestSchema` 校验 `rin-plugin.json`（`manifestVersion: 2`），检查入口文件和 ID 冲突。
3. **生成分片注册表**：
   - `apps/web/src/generated/server-plugins.ts`（Worker 服务端入口 + D1 迁移）
   - `apps/web/src/generated/ssr-plugins.ts`（SSR 页面、Slot 与社区主题）
   - `apps/web/src/generated/islands.ts` & `plugin-assets.json`（客户端 Islands 与样式）
   - `apps/admin/src/generated/plugins.ts`（管理后台扩展）

---

## 清单文件：`rin-plugin.json`

### 功能插件示例

```json
{
  "manifestVersion": 2,
  "id": "guestbook",
  "kind": "plugin",
  "name": "Guestbook",
  "description": "Community visitor guestbook powered by D1 & MCP",
  "version": "1.0.0",
  "entries": {
    "server": "./src/server.ts",
    "ssr": "./src/ssr.tsx",
    "admin": "./src/admin.ts",
    "configSchema": "./src/config.ts",
    "migrations": "./migrations",
    "styles": "./src/styles/guestbook.less"
  },
  "defaultEnabled": true
}
```

### 主题插件示例

```json
{
  "manifestVersion": 2,
  "id": "shiue",
  "kind": "theme",
  "name": "Shiue",
  "version": "1.0.0",
  "entries": {
    "ssr": "./src/index.ts",
    "meta": "./src/meta.ts",
    "styles": "./src/styles/theme.less"
  }
}
```

| 字段 | 说明 |
| :--- | :--- |
| `manifestVersion` | 必填，固定填 `2` |
| `id` / `kind` / `name` | 唯一 ID（`a-z0-9-`）、类型（`"plugin"` 或 `"theme"`）与显示名 |
| `entries.server` | 服务端入口（`defineServerPlugin`） |
| `entries.ssr` | SSR 入口（插件用 `defineSsrPlugin`；主题导出含 `Layout` 的 `RinTheme`） |
| `entries.admin` | 后台入口（`defineAdminPlugin`） |
| `entries.configSchema` | 自动生成后台配置表单的 Schema |
| `entries.islands` / `migrations` / `styles` / `meta` | 客户端交互岛屿、D1 SQL 迁移目录、样式入口、主题元数据 |

---

## 禁用与彻底清理（Purge）

- **禁用插件**：按注册逆序自动注销路由、事件、定时任务、SSR 页面与后台导航（停留在被禁用页时自动跳回 `/`），**但保留数据库表和 `plugin_kv`**，随时可重新启用。
- **彻底清理（Purge）**：在 **后台 → 功能模块** 对已禁用插件或卸载遗留的孤立数据点击清理，会触发 `onUninstall` 钩子并删除全部插件表、`plugin_kv`、配置和迁移记录。
