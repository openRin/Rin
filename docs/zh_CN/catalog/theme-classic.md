# Rin Classic 主题

`classic`（包名 `@openrin/theme-classic`）是 Rin 官方内置的默认零框架 SSR 主题。它基于 `@openrin/jsx` Sync Micro-JSX、`@openrin/ui/ssr` 布局原语与纯 Less 样式表实现，提供经典悬浮/紧凑双导航栏、柔和画布、无边框圆角卡片、响应式目录滚动高亮与内置三态明暗模式切换。

## 架构与目录结构

主题位于 `packages/theme-classic/`，严格遵循主题层依赖边界（仅依赖 `@openrin/jsx`、`@openrin/ui/ssr`、`@openrin/theme-sdk`、`@openrin/i18n`、`@openrin/contracts` 与 `lucide`，不引入 Vue、D1 或 `cloudflare:workers`）：

```text
packages/theme-classic/
├── rin.plugin.json
├── package.json
└── src/
    ├── index.ts                     # defineTheme 入口：导出 Layout、9 个页面与样式资产
    ├── meta.ts                      # 轻量主题元数据（含 builtInThemeToggle: true 与 settingsSchema）
    ├── settings.ts                  # 9 项主题设置 Schema 定义
    ├── theme-color.ts               # 强调色 HEX 校验与 hover/active/RGB 派生调色板
    ├── labels.ts                    # 主题内置多语言文案（skipToContent、目录、RSS、外观等）
    ├── types.ts                     # 视图模型与插槽类型定义
    ├── layouts/
    │   └── BaseLayout.tsx           # HTML 壳层、SEO/OG/hreflang、防闪烁主题脚本与轻量交互脚本
    ├── components/
    │   ├── ClassicHeader.tsx        # 悬浮胶囊 / 紧凑贴顶双模式导航栏与移动端抽屉菜单
    │   ├── ClassicFooter.tsx        # 版权、RSS/Atom/JSON 订阅弹窗与三态主题切换器
    │   └── FeedCard.tsx             # default / editorial 双风格文章卡片
    ├── pages/
    │   ├── Home.tsx                 # 首页列表 / 双列网格与分页
    │   ├── Entry.tsx                # 文章/页面详情、可折叠 TOC、AI 摘要卡片与插件插槽
    │   ├── Archive.tsx              # 按年归档
    │   ├── Tags.tsx                 # 标签云
    │   ├── TagDetail.tsx            # 单标签文章列表
    │   ├── Moments.tsx              # 随笔流
    │   ├── Friends.tsx              # 友链页
    │   ├── Search.tsx               # 全文搜索页
    │   └── NotFound.tsx             # 404 页面
    └── styles/
        ├── classic.less             # 主样式入口
        ├── _tokens-base.less        # 亮暗色 Design Tokens
        ├── _header-nav.less         # 顶部栏与移动抽屉样式
        ├── _layout-misc.less        # 主容器、页脚与通用工具样式
        ├── _feed-cards.less         # 列表与编辑部卡片样式
        ├── _entry-detail.less       # 文章正文、TOC 与 AI 摘要样式
        └── _pages.less              # 归档/标签/随笔/友链/搜索页面样式
```

### 零依赖客户端增强（`BaseLayout.tsx`）

`BaseLayout` 内联了两段轻量原生 JS（不引入任何前端框架）：

1. **`HEAD_THEME_SCRIPT`（首屏防闪烁）**：在 `<head>` 同步读取 `localStorage.getItem("rin-theme-mode")`（`light` / `dark` / `auto`），立即设置 `html.dataset.colorPreference`、`html.dataset.colorMode` 与 `.dark` 类名。
2. **`BODY_ENHANCE_SCRIPT`**：处理三态主题切换按钮（`button[data-classic-mode]`）、系统配色变化监听、导航栏滚动隐藏（`data-behavior="reveal"`）与 `--header-scroll-offset` 动态测量、移动端抽屉菜单与 Esc 关闭、桌面端 TOC `IntersectionObserver` 滚动高亮、RSS `<details>` 点击外部关闭，以及页脚版权区 800ms 内连续点击 3 次直达 `/admin/` 的隐藏入口（`data-classic-secret-admin`）。

## 清单、元数据与主题设置 Schema

### `rin.plugin.json`

| 字段 | 值 |
| --- | --- |
| `manifestVersion` | `2` |
| `id` | `classic` |
| `kind` | `theme` |
| `defaultEnabled` | `true` |
| `locked` | `false` |
| `entry` | `./src/index.ts` |
| `meta` | `./src/meta.ts` |
| `styles` | `./src/styles/classic.less` |

### `builtInThemeToggle: true` 契约

`src/meta.ts` 声明了 `builtInThemeToggle: true`。在 `@openrin/web-host/ssr/page-registry.js` 组装公共 `headerActions` 时：

```tsx
<HeaderActions site={site} showThemeToggle={!theme.builtInThemeToggle} />
```

因为 `Rin Classic` 已在 `ClassicFooter.tsx` 底部渲染了完整的三态（浅色 / 跟随系统 / 深色）外观切换器并绑定 `rin-theme-mode` 持久化逻辑，设置 `builtInThemeToggle: true` 会通知宿主自动隐藏顶栏默认的主题切换按钮，避免同一页面出现两套重复切换控件。

### 主题设置 Schema（`src/settings.ts`）

所有设置项在管理后台「设置 -> 主题配置」自动渲染并持久化：

| 键名（`key`） | 类型 | 默认值 | 可选值 / 说明 |
| --- | --- | --- | --- |
| `accentColor` | `color` | `#fc466b` | 主题强调色；`resolveClassicPalette` 自动推导 `--classic-theme`、`--classic-theme-rgb`、`--classic-theme-hover`（加深 30%）、`--classic-theme-active`（加深 40%）与 `--rin-accent`。 |
| `headerLayout` | `select` | `classic` | `classic`（悬浮胶囊导航栏）/ `compact`（紧凑贴顶导航栏）。 |
| `headerBehavior` | `select` | `fixed` | `fixed`（固定）/ `static`（随页面滚动）/ `reveal`（向下滚动隐藏、向上滚动显现）。 |
| `feedLayout` | `select` | `list` | `list`（单列卡片列表）/ `masonry`（双列网格）。 |
| `feedCardVariant` | `select` | `default` | `default`（标准卡片）/ `editorial`（编辑部风格卡片）。 |
| `showCoverInList` | `boolean` | `true` | 是否在文章列表中显示封面图。 |
| `showCoverInEntry` | `boolean` | `false` | 是否在文章详情页顶部显示封面图。 |
| `invertSvgLogoInDark` | `boolean` | `true` | 当站点头像为 `.svg` 时，深色模式下自动反色处理。 |
| `showAdminEntry` | `boolean` | `true` | 是否在顶栏与页脚显示「管理后台」入口链接（关闭后仍可通过连点页脚版权 3 次进入）。 |

## SSR 插槽与宿主集成

`Rin Classic` 完整挂载了 Rin 主题标准插槽，保证所有功能插件即插即用：

| 插槽 / 渲染属性 | 挂载位置 | 典型提供方 |
| --- | --- | --- |
| `render.headAssets` / `render.headExtra` | `BaseLayout` `<head>` | 样式表、`analytics-insights` 的 `rin-beacon-url` Meta 标签 |
| `slots.headerActions` | `ClassicHeader` 控制区 | 语言切换器及插件顶栏操作 |
| `slots.entryMeta` | `Entry` 标题上方元信息行 | `analytics` 的 PV/UV 计数器（`data-rin-beacon-url`） |
| `slots.afterContent` | `Entry` 正文卡片下方（`.classic-panel`） | `comments` 评论区插件 |
| `render.bodyEndAssets` / `render.bodyEndExtra` | `BaseLayout` `</body>` 前 | `enhancer.js`（代码高亮/KaTeX/Mermaid/灯箱/Beacon）与插件 Island 脚本 |

## 数据库表与迁移

主题不拥有任何数据库表或迁移。主题选择与设置值由平台核心插件 `themes` 持久化在 `site_settings` 中。

## 使用与自定义开发示例

### 在 `rin.config.ts` 中配置

`@openrin/theme-classic` 默认已内置启用，可在后台切换或以本主题为参考蓝本派生自定义主题：

```ts
import { defineTheme } from "@openrin/theme-sdk";
import { themeClassic } from "@openrin/theme-classic";

export default defineTheme({
  ...themeClassic,
  id: "my-classic-fork",
  name: "My Classic Fork",
  // 继承 builtInThemeToggle: true，或改为 false 使用宿主顶栏默认切换器
  builtInThemeToggle: true,
});
```

### 本地开发与类型检查

```bash
bun --cwd packages/theme-classic run check
bun --cwd packages/theme-classic run test
```
