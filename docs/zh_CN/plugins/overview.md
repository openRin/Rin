# 插件架构与清单（`rin-plugin.json`）

Rin 的插件在构建期按环境拆分并静态打包进产物里，运行时可以随时启用、禁用或彻底清理数据。如果没有配置任何社区插件，Rin 不会发起额外的网络请求，也不会增加产物体积。

## 内置插件与社区插件

Rin 将全部 15 个内置插件（`auth`、`entries`、`media`、`renderer-jsx`、`themes`、`tags`、`comments`、`search`、`moments`、`friends`、`analytics`、`analytics-insights`、`ai-summary`、`importer`、`mcp`）放在顶级 `plugins/*` 工作区中，与社区插件共用同一套生命周期和数据隔离机制。社区插件能用到的服务注入、KV 存储、D1 迁移和清理能力，与内置插件完全一致。

## 构建期同步

每次运行 `bun run build`（或 `bun run plugins:sync`）时，构建脚本会读取 `RIN_BUILTIN_PLUGINS`、`RIN_PLUGINS` 和 `RIN_FORCE_PLUGINS`：

1. 从 GitHub 下载对应仓库的压缩包（私有仓库可配置 `GITHUB_TOKEN`），或直接读取 `local:` 指定的本地目录。
2. 校验每个插件的 `rin-plugin.json`（`manifestVersion: 2`），检查入口文件和插件 ID 是否有冲突。
3. 将各插件的 `server`、`ssr`、`admin` 和样式入口分别打包到对应的运行环境中。

## 清单文件：`rin-plugin.json`

功能插件示例：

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
  "migrations": "./migrations",
  "styles": "./src/styles/guestbook.less",
  "defaultEnabled": true,
  "locked": false,
  "i18n": {
    "zh-CN": {
      "name": "留言板",
      "description": "基于 D1 与 MCP 的访客留言板"
    }
  }
}
```

主题插件示例：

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
| `id` / `kind` / `name` | 唯一 ID（`a-z0-9-`）、类型（`"plugin"` 或 `"theme"`）和显示名称 |
| `entries.server` | 服务端入口（`defineServerPlugin`） |
| `entries.ssr` | SSR 入口（插件用 `defineSsrPlugin`；主题导出含 `Layout` 的 `RinTheme`） |
| `entries.admin` | 管理后台入口（`defineAdminPlugin`） |
| `entries.configSchema` | 自动生成后台配置表单的 Schema |
| `entries.islands` / `migrations` / `styles` / `meta` | 客户端交互岛屿、D1 SQL 迁移目录、样式入口、主题元数据 |

## 禁用与彻底清理

- 禁用插件：按注册逆序自动注销路由、事件监听、定时任务、SSR 页面和后台菜单（当前停留在被禁用页面时会自动跳回 `/`），同时保留该插件的数据库表和 KV 数据，方便随时重新启用。
- 彻底清理：在 **管理后台 → 功能模块** 中对已禁用插件或卸载遗留的孤立数据点击清理，会触发 `onUninstall` 钩子，并删除该插件的全部数据表、KV 数据、配置和迁移记录。
