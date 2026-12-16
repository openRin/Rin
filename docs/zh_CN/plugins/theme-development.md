# 主题开发指南

Rin 主题运行在边缘 SSR 之上，使用 `@openrin/theme-sdk` 提供的 **Sync Micro-JSX**（同步字符串模板引擎，零虚拟 DOM 开销）直接输出 HTML，并由 Vite 编译 `.less` 样式表。官方社区瀑布流主题 [`openRin/theme-shiue`](https://github.com/openRin/theme-shiue) 即完全基于这套 SDK 独立构建。

---

## 项目初始化

### 目录结构

```text
my-rin-theme/
├── rin-plugin.json
├── package.json
├── tsconfig.json
└── src/
    ├── meta.ts          # ThemeMetadata + settingsSchema（轻量元数据）
    ├── index.ts         # defineTheme(...) 导出 RinTheme
    ├── layouts/
    │   └── BaseLayout.tsx
    ├── pages/
    │   ├── Home.tsx
    │   ├── Entry.tsx
    │   ├── Archive.tsx
    │   ├── Tags.tsx
    │   ├── TagDetail.tsx
    │   ├── Moments.tsx
    │   ├── Friends.tsx
    │   ├── Search.tsx
    │   └── NotFound.tsx
    └── styles/
        └── theme.less
```

### `package.json` 与 `tsconfig.json`

```bash
bun add -D @openrin/theme-sdk @openrin/contracts @openrin/i18n @openrin/ui lucide
```

在 `tsconfig.json` 中启用 `@openrin/theme-sdk` 的 JSX 编译源：

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "jsx": "react-jsx",
    "jsxImportSource": "@openrin/theme-sdk"
  }
}
```

### `rin-plugin.json`

```json
{
  "manifestVersion": 2,
  "id": "zen-nord",
  "kind": "theme",
  "name": "Zen Nord",
  "description": "Minimalist edge SSR theme",
  "version": "1.0.0",
  "author": "Your Name",
  "entry": "./src/index.ts",
  "meta": "./src/meta.ts",
  "styles": "./src/styles/theme.less"
}
```

> **为什么建议拆分 `meta.ts`？**
> `/api/v1/site` 与管理后台设置页只需要读取主题的 `ThemeMetadata`（名称、版本、配置项 Schema）。将 `meta` 拆到独立文件后，API Worker 只会打包 `meta.ts`，只有真正触发前台 SSR 渲染时才会通过 `loadCommunityTheme()` 按需加载 `src/index.ts` 中的全部页面组件，从而显著减小 API Bundle 体积。

---

## 主题配置项：`ThemeSettingsSchema`

在 `meta.ts` 中通过 `settingsSchema` 声明可配置项后，**后台 → 主题外观** 会自动生成表单，并在 SSR 渲染前通过 `resolveThemeSettings()` 校验默认值与合法性，结果注入 `site.themeSettings`。

| `type` | 必填/可选属性 | 说明与示例 |
| :--- | :--- | :--- |
| `"color"` | `defaultValue: "#d61c59"` | 十六进制颜色值（校验 `#RGB`、`#RRGGBB`、`#RRGGBBAA`） |
| `"select"` | `options: [{ label, value }]`, `defaultValue` | 下拉选择，自动校验是否在 `options` 列表中 |
| `"boolean"` | `defaultValue: true` | 开关控件 |
| `"number"` | `defaultValue: 4` | 有限数值 |
| `"text"` | `defaultValue: "2020"` | 纯文本输入 |

```ts
// src/meta.ts
import type { ThemeMetadata, ThemeSettingsSchema } from "@openrin/contracts/lite";

export const settingsSchema = [
  {
    key: "accentColor",
    label: "Accent Color",
    description: "Primary link and active TOC accent color",
    type: "color",
    defaultValue: "#d61c59",
  },
  {
    key: "maxColumns",
    label: "Max Columns",
    type: "select",
    defaultValue: "3",
    options: [
      { label: "2 Columns", value: "2" },
      { label: "3 Columns", value: "3" },
    ],
  },
  {
    key: "showCoverInEntry",
    label: "Show Cover Image in Entry",
    type: "boolean",
    defaultValue: true,
  },
] as const satisfies ThemeSettingsSchema;

export const themeMeta: ThemeMetadata = {
  id: "zen-nord",
  name: "Zen Nord",
  version: "1.0.0",
  description: "Minimalist edge SSR theme",
  author: "Your Name",
  settingsSchema,
};

export default themeMeta;
```

---

## 9 个必需页面组件与 ViewModel

`defineTheme({ ...themeMeta, Layout: BaseLayout, pages: { ... } })` 要求导出通用 `Layout` 组件（供任意功能插件的 SSR 页面复用页头/页脚）以及核心页面组件。每个页面接收 `{ model, slots, render }`（类型为 `ThemePageProps<TModel, TSlots>`）：

| 页面组件 | `model` 类型 | 特有 `slots` | 核心字段 |
| :--- | :--- | :--- | :--- |
| `Home` | `HomePageViewModel` | `ThemeBaseSlots` | `site`, `entries`, `total`, `page`, `pageSize` |
| `Entry` | `EntryPageViewModel` | `EntryPageSlots` | `site`, `entry`, `stats`, `comments` |
| `Archive` | `ArchivePageViewModel` | `ThemeBaseSlots` | `site`, `groups: Array<{ year, entries }>` |
| `Tags` | `TagsPageViewModel` | `ThemeBaseSlots` | `site`, `tags: TagDTO[]` |
| `TagDetail` | `TagDetailPageViewModel` | `ThemeBaseSlots` | `site`, `tagSlug`, `tagName`, `entries` |
| `Moments` | `MomentsPageViewModel` | `ThemeBaseSlots` | `site`, `moments: MomentDTO[]`, `total` |
| `Friends` | `FriendsPageViewModel` | `FriendsPageSlots` | `site`, `friends: FriendDTO[]`, `noticeHtml` |
| `Search` | `SearchPageViewModel` | `SearchPageSlots` | `site`, `initialQuery` |
| `NotFound` | `NotFoundPageViewModel` | `ThemeBaseSlots` | `site`, `path` |

### `Slots` 契约（必须正确渲染）

框架通过 `slots` 向主题注入跨主题一致的交互功能与统计埋点，**请务必渲染所有对应插槽**：

- `slots.headerActions`（所有页面）：内置多语言切换菜单与亮暗主题切换按钮。
- `slots.entryMeta`（`Entry` 页）：带有 `data-rin-visit-entry` 与 `data-views-template` 属性的阅读量/访客数节点，由前台 `enhancer.ts` 自动上报 `POST /api/v1/analytics/visit` 并刷新数字。
- `slots.afterContent`（`Entry` 页）：静态评论树与评论表单 Island（`Comments`）。
- `slots.friendApply`（`Friends` 页）：友链自助申请表单 Island（`FriendApply`）。
- `slots.searchIsland`（`Search` 页）：全文搜索 Island（`Search`）。

### `ThemeRenderContext`（`render`）

- `render.origin` / `render.pathname`：当前请求的站点源与路径，用于生成 `canonical` 和 `hreflang` 链接。
- `render.headAssets`：框架注入的基础 CSS、当前主题 CSS（对应 `rin-plugin.json` 的 `styles`）、模块样式以及 Island `modulepreload` 标签，**必须放在 `<head>` 中**。
- `render.headExtra`：社区模块的 `headHtml()` 以及用于页面访问统计的 `<meta name="rin-visit-path" ... />`，**必须放在 `<head>` 中**。
- `render.bodyEndAssets`：按需注入的 `enhancer.js` 与 `islands.js`（已自动带 `data-cfasync="false"`），**必须放在 `</body>` 前**。
- `render.bodyEndExtra`：社区模块的 `bodyEndHtml()` 与代码高亮/灯箱增强标记，**必须放在 `</body>` 前**。

---

## `@openrin/theme-sdk` 原语与辅助函数

### 布局与 UI 原语

| 组件 | 关键 Props | 用途 |
| :--- | :--- | :--- |
| `Row` / `Column` | `gap`, `align`, `justify`, `wrap`, `as` | Flex 行/列布局 |
| `Grid` / `Masonry` | `cols` (`1\|2\|3\|4\|"auto"`), `gap` | 网格与双/三列瀑布流容器 |
| `Container` / `Surface` | `size` (`sm\|md\|lg\|xl\|full`), `variant`, `padding` | 版心宽度与卡片表面 |
| `Text` / `Badge` / `Spacer` | `tone`, `size`, `weight`, `truncate`, `clamp` | 排版文本与徽章 |
| `RinImage` | `src`, `size` (`xs\|sm\|md\|lg`), `sizes`, `variants`, `loading` | 自动输出响应式变体 `srcset` 与 `data-rin-original-src` 回退 |
| `Avatar` | `src`, `name`, `size` (`sm\|md\|lg`) | 头像（无图时显示首字母） |
| `Icon` | `icon` (`IconNode` from `lucide`), `size`, `strokeWidth` | 渲染 Lucide 图标（禁止手写 `<svg>`） |
| `RinEmptyState` | `title`, `description`, `action` | 空状态占位 |
| `InlineScript` / `InlineStyle` | `code` / `css` | `InlineScript` 自动附带 `data-cfasync="false"` 绕过 Cloudflare Rocket Loader |
| `RawHtml` | `html` | 插入**已经过 `sanitizeRenderedHtml` 处理**的可信 HTML |

### 路由与正文处理辅助函数

- `buildLocalizedPath(path, locale, defaultLocale)`（来自 `@openrin/i18n/routing`）：生成带语言前缀的规范站内链接。
- `rewriteResponsiveImagesInHtml(entry.renderedHtml, "lg")`（来自 `@openrin/contracts/lite`）：将正文中的图片替换为响应式变体 `srcset`，并附带原图回退属性供灯箱与错误处理使用。
- `site.t(key, params)`：调用内置多语言翻译函数（`nav.home`、`entry.publishedOn`、`entry.readingTime` 等）。

---

## 样式与生产最佳实践

1. **Head 完整性**：
   - 当 `site.siteFavicon` 为空时，输出 `<link rel="icon" href="data:," />` 占位，防止浏览器回退请求 `/favicon.ico`。
   - 非空时推断 MIME 类型（`.webp` / `.png` / `.svg` / `.ico`），同时输出 `<link rel="icon">` 与 `<link rel="apple-touch-icon">`。
2. **暗色模式**：
   - 在 `<head>` 尽早执行内联 `<InlineScript>` 读取 `localStorage.getItem("rin-theme-mode")`（`"light" | "dark" | "auto"`），同步设置 `document.documentElement.classList.toggle("dark", ...)` 与 `data-color-mode` 避免闪烁。
3. **正文与代码块**：
   - 正文容器添加 `class="rin-prose"` 以继承 `@openrin/ui/styles/tokens.less` 的排版、表格、KaTeX 数学公式、Mermaid 与代码块样式。
   - 前台 `enhancer.ts` 会自动将 `.rin-prose pre` 包裹进 `.rin-code-block` 并固定 `.rin-copy-btn` 复制按钮在右上角，主题无需重复实现复制逻辑。
4. **KaTeX 数学公式**：
   - 根据 `hasMath`（来自 `entry.features.hasMath`）按需在 `<head>` 引入 KaTeX CSS，避免无公式页面产生额外请求。
