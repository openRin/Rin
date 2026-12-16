# 插件架构与清单（`rin-plugin.json`）

Rin 采用**构建期静态集成 + 运行期按需开关**的插件架构。所有社区主题（`theme`）与功能模块（`module`）在执行 `bun run build` 时由插件同步管线拉取、校验并生成强类型注册表，直接打包进 Cloudflare Workers 与静态资源目录中，既保证边缘冷启动性能，又避免运行期动态拉取带来的安全与配额风险。

> 当未配置任何插件（`RIN_PLUGINS` 与 `RIN_FORCE_PLUGINS` 均为空）时，构建管线会生成确定性的空桩文件，不会发起任何网络请求，也没有额外运行时体积开销。

---

## 构建期同步管线

每次执行 `bun run build`（或手动运行 `bun scripts/fetch-plugins.ts`）时，`scripts/lib/plugins.ts` 会按以下流程处理插件：

1. **解析插件源**：合并 `RIN_PLUGINS`（常规社区插件）与 `RIN_FORCE_PLUGINS`（构建期强制锁定模块）。
2. **拉取与解压**：
   - 远端 GitHub 仓库通过 `https://codeload.github.com/<owner>/<repo>/tar.gz/<ref>` 下载源码压缩包并安全解压至临时目录 `.rin-plugins/plugin-<i>`（自动校验路径穿越）；私有仓库可通过 `GITHUB_TOKEN` 鉴权。
   - 本地调试目录（`local:` / `file:`）直接复制到工作区临时目录。
3. **校验清单**：读取插件根目录（或 Monorepo 子目录）下的 `rin-plugin.json`，使用 `@openrin/contracts` 中的 `RinPluginManifestSchema` 进行严格校验，并检查 `entry`、`meta`、`adminEntry`、`styles` 指向的文件是否存在、ID 是否与内置模块/主题冲突。
4. **生成绑定代码**：
   - `apps/web/src/generated/plugins.ts`：导出 `COMMUNITY_THEME_METADATA_LIST`、`loadCommunityTheme(activeThemeId)`、`COMMUNITY_MODULES` 与 `FORCED_MODULE_IDS`。
   - `apps/web/src/generated/styles/*` 与 `apps/web/src/generated/plugin-styles.json`：生成 `.less` / `.css` 样式入口，交由 Vite 打包为独立静态资源。
   - `apps/admin/src/generated/plugins.ts`：导出 `ADMIN_PLUGINS`，注入管理后台 SPA。

### `RIN_PLUGINS` 与 `RIN_FORCE_PLUGINS` 的区别

| 环境变量 | 用途 | 后台模块开关 | API 中间件 / 路由守卫 |
| :--- | :--- | :--- | :--- |
| `RIN_PLUGINS` | 常规安装社区主题或模块 | 可在 **后台 → 功能模块** 启用或禁用 | 受 `requireFeature("<id>")` 与 `site_settings` 模块状态控制 |
| `RIN_FORCE_PLUGINS` | 强制安装并锁定功能模块（支持传入模块 ID 或完整源地址） | 后台显示锁定状态，不可关闭 | 跳过运行期开关检查，始终生效（例如官方 `openRin/plugin-demo-mode`） |

---

## 支持的插件源格式

多个插件条目可使用换行、逗号、分号或空格分隔，以 `#` 开头的行视为注释：

| 格式 | 示例 | 说明 |
| :--- | :--- | :--- |
| 默认分支简写 | `openRin/theme-shiue` | 拉取 `HEAD` 默认分支 |
| 指定分支 / Tag | `openRin/theme-shiue#main`、`owner/repo@v1.2.0` | `#` 或 `@` 后指定分支或版本 Tag |
| 完整 GitHub URL | `https://github.com/owner/rin-mod-guestbook@v1.0.0` | 支持 `.git` 后缀自动去除 |
| Monorepo 子目录 | `https://github.com/owner/rin-plugins/tree/main/packages/my-plugin` | 指定分支及仓库内子目录路径 |
| 固定 Commit SHA | `https://github.com/owner/repo/commit/abc1234` | 精确锁定到某次提交 |
| 本地目录调试 | `local:./my-plugin`、`file:../rin-plugin-demo` | 相对于 Rin 工作区根目录的路径 |

---

## 清单文件：`rin-plugin.json`

每个插件（或 Monorepo 子目录）根目录都必须包含 `rin-plugin.json`。

### 完整示例

```json
{
  "id": "guestbook",
  "kind": "module",
  "name": "Guestbook",
  "description": "Community visitor guestbook powered by D1",
  "version": "1.0.0",
  "author": "Your Name",
  "entry": "./src/index.ts",
  "adminEntry": "./src/admin.ts",
  "styles": "./src/styles/guestbook.less",
  "defaultEnabled": true
}
```

### 字段规范与校验规则

| 字段 | 必填 | 类型 | 默认值 | 校验规则与说明 |
| :--- | :--- | :--- | :--- | :--- |
| `id` | 是 | `string` | — | 匹配 `^[a-z0-9][a-z0-9-]{1,48}$`（`2-49` 个小写字母、数字或连字符）。不可与内置 ID 冲突。 |
| `kind` | 是 | `"theme" \| "module"` | — | 声明插件类型为前端主题或功能模块。 |
| `name` | 是 | `string` | — | `1-80` 字符，在后台主题/模块列表中展示的名称。 |
| `entry` | 是 | `string` | — | 相对路径，不可包含 `..`、`\` 或前导 `/`。主题导出 `RinTheme`，模块导出 `RinFeatureModulePlugin`。 |
| `meta` | 否 | `string` | — | *（仅主题）* 单独导出 `ThemeMetadata` 的相对路径，避免 API Worker 打包整套主题页面渲染代码。 |
| `adminEntry` | 否 | `string` | — | *（仅模块）* 管理后台扩展入口文件相对路径，默认导出 `RinAdminPlugin`。 |
| `styles` | 否 | `string` | — | `.less` 或 `.css` 样式入口相对路径，由 Vite 编译并注入对应主题或模块启用页面。 |
| `description` | 否 | `string` | `""` | `<= 240` 字符的简短介绍。 |
| `version` | 否 | `string` | `"0.1.0"` | `<= 32` 字符的语义化版本号。 |
| `author` | 否 | `string` | `"Community"` | `<= 80` 字符的作者名。 |
| `defaultEnabled` | 否 | `boolean` | `true` | *（仅模块）* 管理员未手动切换前的默认启用状态。 |

> **保留内置 ID 列表**：主题保留 `classic`；功能模块保留 `comments`、`search`、`moments`、`friends`、`analytics`、`analytics-insights`、`ai-summary`、`importer`。社区插件不可占用这些 ID。

---

## `@openrin/*` SDK 包与运行边界

独立开发社区插件时，请通过 npm 安装已发布的 `@openrin/*` SDK 包：

| 包名 | 用途 | 适用场景 |
| :--- | :--- | :--- |
| `@openrin/theme-sdk` | `defineTheme`、`defineThemeMeta`、Sync Micro-JSX、布局与图像原语 | 主题开发 |
| `@openrin/contracts` | `RinFeatureModulePlugin`、D1 接口、`Router`、校验器 `v`、DTO 与常量 | 模块后端 & 主题类型 |
| `@openrin/contracts/lite` | 轻量纯类型与响应式图片 URL 工具（无服务端运行时代码） | 主题前端 / 客户端脚本 |
| `@openrin/i18n` | 多语言路由辅助 `buildLocalizedPath` 与本地化工具 | 主题 & 模块 |
| `@openrin/markdown/edge` | `renderMarkdownEdgeFallback`、`sanitizeRenderedHtml` | 模块安全渲染用户 Markdown/HTML |
| `@openrin/ui` | `RinButton`、`RinCard`、`RinBadge`、`RinDialog`、`toast` 与样式变量 | Admin 扩展 & 样式 tokens |

### 运行环境约束（Cloudflare Workers Free Tier）

- **禁止 Node 专属 API**：插件的服务端与 SSR 代码运行在 `workerd` 中，**严禁**导入 `node:fs`、`node:child_process`、`node:path` 或原生扩展；加密/哈希请使用标准 Web Crypto（`crypto.subtle`）。
- **无额外付费绑定假设**：仅假定存在 `DB`（D1）与 `ASSETS`；若使用 R2 或其他可选绑定，务必做存在性判断与降级处理。
- **HTML 安全**：任何由用户提交并在前台渲染的 HTML/SVG 内容，必须经过 `@openrin/markdown/edge` 的 `sanitizeRenderedHtml()` 清洗。
- **禁止手写 `<svg>`**：主题 SSR 请使用 `@openrin/theme-sdk` 的 `<Icon icon={...} />`（搭配 `lucide`），Admin 扩展请使用 `lucide-vue-next`（传入 `:size="N"`）。

---

## 下一步

- 开发视觉主题：阅读 [主题开发指南](./theme-development.md)
- 开发后端接口、中间件与定时任务：阅读 [功能模块与服务端开发](./module-development.md)
- 为插件添加后台管理界面：阅读 [管理后台扩展（`adminEntry`）](./admin-extensions.md)
- 本地联调、单元测试与上线：阅读 [本地调试、测试与发布](./testing-and-publishing.md)
