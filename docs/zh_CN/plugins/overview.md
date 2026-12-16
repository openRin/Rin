# 插件架构与清单（`rin-plugin.json` v3）

Rin v3 采用 **构建期静态分片集成 + 运行期 `@openrin/plugin-kernel` 微内核 + `@openrin/edge-core` 边缘技术底座** 的插件架构：

- **构建期静态打包**：执行 `bun run build` 时，插件同步管线拉取、校验社区插件，并按运行环境生成分片入口（`server` / `ssr` / `admin` / `islands` / `styles`），确保 Cloudflare Workers 零动态代码执行、极速冷启动。
- **运行期微内核（`@openrin/plugin-kernel` + `@openrin/edge-core`）**：基于 `Kernel`、`Fiber`、`Context`、`Service`、`inject`、`EventBus` 与确定性 **LIFO Dispose**，并由 `@openrin/edge-core` 下放 D1、R2 Blob、Tasks/Queue、Assets、Tag-Based Static Engine、双模 `<cf-live>` 与声明式 `ResourceRuntime`。
- **内置与社区 100% 平等**：核心基础设施表仅保留 7 张内核表（`site_settings`、`d1_migrations`、`plugin_kv`、`plugin_tables`、`static_pages`、`static_tag_index`、`static_revalidation_queue`）。基础插件（`auth`、`entries`、`media`、`renderer-jsx`）与全部 **10 个功能插件**（`tags`、`comments`、`search`、`moments`、`friends`、`analytics`、`analytics-insights`、`ai-summary`、`importer`、`mcp`）及社区插件运行在完全相同的内核与清理契约上。

> 当未配置任何社区插件（`RIN_PLUGINS` 与 `RIN_FORCE_PLUGINS` 均为空）时，构建管线会生成确定性的空桩文件，不会发起任何网络请求，也没有额外运行时体积开销。

---

## 构建期同步管线

每次执行 `bun run build`（或 `bun run plugins:sync`）时，`scripts/lib/plugins.ts` 会按以下流程处理插件：

1. **解析插件源**：合并 `RIN_PLUGINS`（常规社区插件）与 `RIN_FORCE_PLUGINS`（构建期强制锁定插件）。
2. **拉取与解压**：
   - 远端 GitHub 仓库通过 `https://codeload.github.com/<owner>/<repo>/tar.gz/<ref>` 下载源码压缩包并安全解压至临时目录 `.rin-plugins/plugin-<i>`（自动校验路径穿越）；私有仓库可通过 `GITHUB_TOKEN` 鉴权。
   - 本地调试目录（`local:` / `file:`）直接复制到工作区临时目录。
3. **校验清单**：读取根目录（或 Monorepo 子目录）下的 `rin-plugin.json`，使用 `RinPluginManifestSchema` 校验 `manifestVersion: 2` 及所有分片入口文件是否存在、ID 是否冲突。
4. **生成分片绑定代码**：
   - `apps/web/src/generated/server-plugins.ts`：Server 插件入口、D1 迁移清单与强制插件 ID。
   - `apps/web/src/generated/ssr-plugins.ts`：SSR 插件入口与主题注册表。
   - `apps/web/src/generated/islands.ts`：客户端水合 Islands 注册表。
   - `apps/web/src/generated/plugin-assets.json`：按主题/插件映射的样式资源路径。
   - `apps/admin/src/generated/plugins.ts`：管理后台 `ADMIN_PLUGINS` 注册表。

---

## 清单文件：`rin-plugin.json`（v2）

### 功能插件示例（`kind: "plugin"`）

```json
{
  "manifestVersion": 2,
  "id": "guestbook",
  "kind": "plugin",
  "name": "Guestbook",
  "description": "Community visitor guestbook powered by D1 & MCP",
  "version": "1.0.0",
  "author": "Your Name",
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

### 主题插件示例（`kind: "theme"`）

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

### 清单字段说明

| 字段 | 必填 | 说明 |
| :--- | :--- | :--- |
| `manifestVersion` | 是 | 固定为 `2`。 |
| `id` | 是 | 匹配 `^[a-z0-9][a-z0-9-]{1,48}$`，不可与内置 ID 冲突。 |
| `kind` | 是 | `"plugin"`（功能插件）或 `"theme"`（主题插件）。 |
| `name` | 是 | `1-80` 字符展示名称。 |
| `entries.server` | 否 | Server Worker 插件入口（默认导出 `defineServerPlugin(...)`）。 |
| `entries.ssr` | 否 | SSR 入口（插件默认导出 `defineSsrPlugin(...)`；主题默认导出含 `Layout` 的 `RinTheme`）。 |
| `entries.admin` | 否 | 管理后台入口（默认导出 `defineAdminPlugin(...)`）。 |
| `entries.configSchema` | 否 | 独立导出的 `PluginConfigSchema`，用于后台自动生成配置表单。 |
| `entries.islands` | 否 | 客户端交互 Island 入口映射。 |
| `entries.migrations` | 否 | 插件专属 D1 SQL 迁移目录。 |
| `entries.styles` | 否 | `.less` / `.css` 样式入口。 |
| `entries.meta` | 否 | *（仅主题）* 独立导出的 `ThemeMetadata`。 |
| `defaultEnabled` | 否 | 默认启用状态（默认 `true`）。 |

---

## 4 层禁用与清理闭环

Rin 为所有插件（包括内置插件）提供平等的生命周期与数据清理保证：

1. **运行期热卸载（LIFO Dispose）**：禁用插件或依赖服务下线时，Fiber 按注册逆序自动注销路由、事件监听、定时任务、Markdown 钩子、SSR 页面/Slot 及后台导航/路由（若当前停留在被禁用插件的后台路由，自动跳转回 `/`），并级联卸载强依赖它的子插件。
2. **边缘缓存与异步收敛**：配置或开关变更自动递增 `cacheEpoch` 并广播失效通知；R2 公开镜像同步清理，队列消费者对已禁用插件的遗留任务直接 `ack()` 避免死信重试风暴。
3. **禁用保留 vs 彻底清理（Purge）**：禁用插件保留其 D1 表与 `plugin_kv` 数据以便随时重新启用；在 **后台 → 功能模块** 对已禁用插件或历史卸载残留的**孤立插件数据**执行 **彻底清理数据（Purge）**，将调用 `onUninstall` 钩子、删除所有归属表（核心宿主表除外）、清空 `plugin_kv`、配置及 `d1_migrations` 记录。
4. **全链路可观测性**：`GET /api/v1/admin/plugins/runtime` 实时暴露每个插件的 Fiber 状态（`active` / `pending` / `disabled` / `failed`）、提供的服务、强/可选依赖、归属表与孤立数据预览。
