# 社区插件与主题（`RIN_PLUGINS`）

Rin 支持构建期集成社区 **主题（theme）** 与 **功能模块（module）**。你可以在 **后台 → 功能模块** 通过内置 **GitHub App 插件管理器** 可视化管理插件仓库，或手动配置 `RIN_PLUGINS` 环境变量 / GitHub Actions Repository Variable。在执行 `bun run build` 时，Rin 会自动拉取并将其打包进 Worker 与静态资源。

> 当 `RIN_PLUGINS` 为空时，Rin 会生成确定性的空桩代码，不会发起任何网络请求，也没有额外运行时开销。

---

## 安装插件

### 方式一：后台一键管理（GitHub App）

1. 打开 **后台 → 功能模块**，依次完成 **创建 GitHub App**（一键清单流程）与 **安装到仓库**，授权访问你的 Rin 仓库。
2. 在 **插件仓库** 中添加目标插件（例如 `openRin/theme-shiue#main`）。
3. 点击 **立即部署** 同步 `RIN_PLUGINS` 并自动触发 GitHub Actions 部署工作流。

### 方式二：手动配置 `RIN_PLUGINS` 变量

多个插件可使用换行、逗号、分号或空格分隔，以 `#` 开头的行视为注释：

```env
RIN_PLUGINS="
  # 官方社区主题（Shiue 瀑布流）
  openRin/theme-shiue#main
  # 固定到指定 Tag、Commit 或 Monorepo 子目录
  https://github.com/owner/rin-mod-guestbook@v1.0.0
  https://github.com/owner/rin-plugins/tree/main/packages/my-plugin
  https://github.com/owner/rin-pinned/commit/abc1234
"
```

本地调试插件时，可直接引用工作区相对目录：

```bash
RIN_PLUGINS="local:./my-plugin" bun run build
```

如需拉取私有 GitHub 仓库，请在构建环境提供 `GITHUB_TOKEN`。

---

## 开发者文档系列

如需从零开发社区主题或功能模块，请阅读完整的 **插件开发文档系列**：

- [插件架构与清单（`rin-plugin.json`）](../plugins/overview.md) — 构建期同步管线、`RIN_PLUGINS` / `RIN_FORCE_PLUGINS`、清单校验规则与 `@openrin/*` SDK 包
- [主题开发指南](../plugins/theme-development.md) — Sync Micro-JSX、`ThemeSettingsSchema`、9 个页面组件、Slots、响应式图片与样式规范
- [功能模块与服务端开发](../plugins/module-development.md) — `createApiRoutes`、`Router` 与校验器 `v`、D1 数据库、`apiMiddleware` 与 `onScheduled` 定时任务
- [管理后台扩展（`adminEntry`）](../plugins/admin-extensions.md) — 注入全局 Root 浮层、注册后台路由与使用 `@openrin/ui` 组件
- [本地调试、测试与发布](../plugins/testing-and-publishing.md) — `local:` 联调、单元测试、R2 镜像兼容性清单与 GitHub 发布

> 下面提供最小开发模板作为快速参考；完整细节请查看上方对应章节。

### 使用 `@openrin/*` npm SDK 独立开发

推荐在独立仓库中引用已发布的 `@openrin/*` SDK 包进行开发（完整实战示例可参考 [`openRin/theme-shiue`](https://github.com/openRin/theme-shiue)）：

```bash
bun add -D @openrin/theme-sdk @openrin/contracts @openrin/i18n
```

若主题使用 Sync Micro-JSX（`.tsx`），请在 `tsconfig.json` 中配置 `jsxImportSource`：

```json
{
  "compilerOptions": {
    "jsx": "react-jsx",
    "jsxImportSource": "@openrin/theme-sdk"
  }
}
```

每个插件（或 Monorepo 子目录）根目录必须包含 `rin-plugin.json` 清单文件：

```json
{
  "id": "my-plugin",
  "kind": "module",
  "name": "My Plugin",
  "description": "Short description shown in Admin",
  "version": "0.1.0",
  "author": "Your Name",
  "entry": "./src/index.ts",
  "meta": "./src/meta.ts",
  "styles": "./src/styles.less",
  "defaultEnabled": true
}
```

### 清单字段说明

| 字段 | 必填 | 说明 |
| :--- | :--- | :--- |
| `id` | 是 | 唯一 kebab-case 标识（`2-49` 个 `[a-z0-9-]` 字符），不可与内置 ID 冲突（`classic`、`comments`、`search`、`moments`、`friends`、`analytics`、`analytics-insights`、`ai-summary`、`importer`）。 |
| `kind` | 是 | `"theme"` 或 `"module"`。 |
| `name` | 是 | 展示名称（`1-80` 字符）。 |
| `entry` | 是 | TypeScript/JavaScript 入口模块相对路径。 |
| `meta` | 否 | *（仅主题）* 单独导出 `themeMeta`（`ThemeMetadata`）的路径，用于减小 API bundle 体积。 |
| `styles` | 否 | 交由 Vite 打包的 `.less` 或 `.css` 样式文件相对路径。 |
| `description` | 否 | 简短描述（`<= 240` 字符）。 |
| `version` | 否 | 语义化版本号（默认 `"0.1.0"`）。 |
| `author` | 否 | 作者名称（默认 `"Community"`）。 |
| `defaultEnabled` | 否 | *（仅模块）* 后台首次切换前的默认启用状态（默认 `true`）。 |

---

### 最小社区主题示例（`kind: "theme"`）

从 `entry` 默认导出 `RinTheme`（并可选在 `meta` 中单独导出 `themeMeta`）：

```ts
// src/meta.ts
import type { ThemeMetadata } from "@openrin/contracts/lite";

export const themeMeta: ThemeMetadata = {
  id: "zen-nord",
  name: "Zen Nord",
  version: "1.0.0",
  description: "Minimalist community theme",
  author: "Community",
  settingsSchema: [],
};

export default themeMeta;
```

```ts
// src/index.ts
import { defineTheme } from "@openrin/theme-sdk";
import { themeMeta } from "./meta.ts";

export default defineTheme({
  ...themeMeta,
  pages: {
    // 实现 Home, Entry, Archive, Tags, TagDetail, Moments, Friends, Search, NotFound
  },
});
```

---

### 最小功能模块示例（`kind: "module"`）

从 `entry` 默认导出 `RinFeatureModulePlugin`：

```ts
// src/index.ts
import type { RinFeatureModulePlugin } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";

const plugin: RinFeatureModulePlugin = {
  id: "guestbook",
  name: "Guestbook",
  description: "Community visitor guestbook",
  defaultEnabled: true,
  navItem: { label: "Guestbook", path: "/guestbook" },
  headHtml: ({ siteName }) => `<meta name="x-rin-site" content="${siteName}">`,
  createApiRoutes() {
    const app = new Router();
    app.get("/ping", (c) => c.json({ ok: true }));
    return app;
  },
};

export default plugin;
```

- `createApiRoutes()` 返回的路由会自动挂载在 `/api/v1/plugins/<id>`，并由 `requireFeature("<id>")` 守卫。
- 模块会在 **后台 → 功能模块** 显示 `社区` 徽章，支持运行时动态启用或禁用。
- 由于插件最终会打包进 Cloudflare Workers（`workerd`），运行时代码中请勿使用 `node:fs`、`node:child_process` 等 Node 专属 API。
