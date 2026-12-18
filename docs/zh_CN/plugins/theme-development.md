# 主题开发指南

Rin 主题通过 `@openrin/theme-sdk` 的同步 JSX 模板引擎在边缘直接渲染 HTML，样式表由 Vite 编译 `.less` 文件生成。官方社区瀑布流主题 [`openRin/theme-shiue`](https://github.com/openRin/theme-shiue) 就是基于这套 SDK 独立构建的。

## 项目初始化

### 目录结构

```text
my-rin-theme/
├── rin.plugin.json
├── package.json
├── tsconfig.json
└── src/
    ├── meta.ts          # 主题元数据与配置 Schema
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

### 依赖与 TypeScript 配置

```bash
bun add -D @openrin/theme-sdk @openrin/contracts @openrin/i18n @openrin/ui lucide
```

在 `tsconfig.json` 中配置 JSX 编译源：

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "jsx": "react-jsx",
    "jsxImportSource": "@openrin/jsx"
  }
}
```

### 清单文件 `rin.plugin.json`

```json
{
  "manifestVersion": 2,
  "id": "zen-nord",
  "kind": "theme",
  "name": "Zen Nord",
  "description": "Minimalist edge SSR theme",
  "version": "1.0.0",
  "author": "Your Name",
  "entries": {
    "ssr": "./src/index.ts",
    "meta": "./src/meta.ts",
    "styles": "./src/styles/theme.less"
  }
}
```

建议把 `meta.ts` 和 `index.ts` 拆开：`/api/v1/site` 和后台设置页只需要读取主题名称、版本和配置项 Schema，拆开后只有真正渲染前台页面时才会加载完整的页面组件。

## 主题配置项

在 `meta.ts` 中通过 `settingsSchema` 声明可配置项后，**管理后台 → 主题外观** 会自动生成对应的表单。渲染前系统会校验配置值，并注入到 `site.themeSettings`。

| `type` | 常用属性 | 说明 |
| :--- | :--- | :--- |
| `"color"` | `defaultValue: "#d61c59"` | 十六进制颜色值（支持 `#RGB`、`#RRGGBB`、`#RRGGBBAA`） |
| `"select"` | `options: [{ label, value }]`, `defaultValue` | 下拉选择，自动校验是否在 `options` 列表中 |
| `"boolean"` | `defaultValue: true` | 开关控件 |
| `"number"` | `defaultValue: 4` | 数值输入 |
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

## 必需的页面组件与 ViewModel

`defineTheme({ ...themeMeta, Layout: BaseLayout, pages: { ... } })` 需要导出一个通用 `Layout` 组件（供功能插件的 SSR 页面复用页头和页脚）以及 9 个页面组件。每个页面组件接收 `{ model, slots, render }`（类型为 `ThemePageProps<TModel, TSlots>`）：

| 页面组件 | `model` 类型 | `slots` 类型 | 主要字段 |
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

### 插槽契约

框架通过 `slots` 向主题注入通用的交互功能与统计节点，开发主题时请记得把它们渲染出来：

- `slots.headerActions`（所有页面）：多语言切换菜单与亮暗模式切换按钮。
- `slots.entryMeta`（`Entry` 页）：阅读量和访客数展示节点，由前台脚本自动上报并更新数字。
- `slots.beforeContent`（`Entry` 页，来自 `entry:before-content`）：正文上方插入区。
- `slots.afterProse`（`Entry` 页，来自 `entry:after-prose`）：正文 `.rin-prose` 下方、标签/作者/评论之前，适合版权声明、赞赏或作者卡片。
- `slots.afterContent`（`Entry` 页，来自 `entry:after-content`）：文章底部评论列表与评论表单。
- `slots.friendApply`（`Friends` 页）：友链自助申请表单。
- `slots.searchIsland`（`Search` 页）：全文搜索组件。

### 渲染上下文（`render`）

- `render.origin` / `render.pathname`：当前请求的站点源与路径，用于生成 `canonical` 和 `hreflang` 链接。
- `render.headAssets`：基础 CSS、当前主题 CSS、插件样式以及预加载标签，必须放进 `<head>`。
- `render.headExtra`：插件注入的头部内容与统计元标签，必须放进 `<head>`。
- `render.bodyEndAssets`：按需加载的前台增强脚本和交互组件脚本，必须放在 `</body>` 之前。
- `render.bodyEndExtra`：插件注入的页尾内容与正文增强标记，必须放在 `</body>` 之前。

## `@openrin/theme-sdk` 组件与工具

### 布局与 UI 原语

| 组件 | 常用 Props | 用途 |
| :--- | :--- | :--- |
| `Row` / `Column` | `gap`, `align`, `justify`, `wrap`, `as` | Flex 行/列布局 |
| `Grid` / `Masonry` | `cols` (`1\|2\|3\|4\|"auto"`), `gap` | 网格与瀑布流容器 |
| `Container` / `Surface` | `size` (`sm\|md\|lg\|xl\|full`), `variant`, `padding` | 版心宽度与卡片容器 |
| `Text` / `Badge` / `Spacer` | `tone`, `size`, `weight`, `truncate`, `clamp` | 排版文本与徽章 |
| `RinImage` | `src`, `size` (`xs\|sm\|md\|lg`), `sizes`, `variants`, `loading` | 输出响应式 `srcset` 与原图回退属性 |
| `Avatar` | `src`, `name`, `size` (`sm\|md\|lg`) | 头像（无图时显示首字母） |
| `Icon` | `icon` (`IconNode` from `lucide`), `size`, `strokeWidth` | 渲染 Lucide 图标（不要手写 `<svg>`） |
| `RinEmptyState` | `title`, `description`, `action` | 空状态占位 |
| `InlineScript` / `InlineStyle` | `code` / `css` | `InlineScript` 会自动带上 `data-cfasync="false"` 绕过 Rocket Loader |
| `RawHtml` | `html` | 插入已经过 `sanitizeRenderedHtml` 处理的 HTML |

### 路由、导航与正文工具

- `site.navItems`（`ThemeNavItem[]`，包含 `{ label, href, active?, external?, iconSvg?, iconUrl?, activeIconSvg?, activeIconUrl?, iconOnly?, tooltip? }`）：由后台「站点设置 → 导航菜单」与插件导航项合并生成；当导航项处于激活态且配置了激活态图标时，`iconSvg` / `iconUrl` 会自动切换为对应激活态图标。渲染外部链接时应按 `item.external` 附加 `target="_blank"` 与 `rel="noopener noreferrer"`；支持使用 `.rin-nav-icon`、`.rin-nav-label-sr` 与 `data-rin-tooltip` 呈现导航图标、仅图标模式及悬停提示（移动端抽屉仍保持显示完整文字标签）。
- `buildLocalizedPath(path, locale, defaultLocale)`（来自 `@openrin/i18n/routing`）：生成带语言前缀的站内链接。
- `buildPaginationHref(basePath, page, query?)`（来自 `@openrin/theme-sdk`）：生成标准分页链接（首页自动省略 `?page=1`，兼容边缘缓存规范化）。
- `rewriteResponsiveImagesInHtml(entry.renderedHtml, "lg")`（来自 `@openrin/contracts/lite`）：把正文里的图片替换为响应式变体并保留原图回退属性。
- `site.t(key, params)`：调用内置多语言翻译函数（如 `nav.home`、`entry.publishedOn`、`entry.readingTime`）。

## 样式与页面细节

1. Favicon 处理：当 `site.siteFavicon` 为空时，输出 `<link rel="icon" href="data:," />` 避免浏览器请求不存在的 `/favicon.ico`；非空时根据扩展名输出 `<link rel="icon">` 和 `<link rel="apple-touch-icon">`。
2. 暗色模式：在 `<head>` 尽早放一段内联 `<InlineScript>` 读取 `localStorage.getItem("rin-theme-mode")`（`"light" | "dark" | "auto"`），同步切换 `html.dark` 和 `data-color-mode` 避免页面闪烁。
3. 正文与代码块：为正文容器加上 `class="rin-prose"` 以继承排版、表格、KaTeX 公式、Mermaid 和代码块样式；前台增强脚本会自动为代码块加上复制按钮，主题不用重复实现。
4. 样式变量与评论区定制：在主题 `.less` 中直接使用宿主注入的 `var(--rin-*)` CSS 变量，**不要**裸写 `@import "@openrin/ui/styles/*.less"`；如需定制评论区外观，通过覆写 `--rin-comment-*` 变量（如 `--rin-comment-card-bg`、`--rin-comment-card-border`、`--rin-comment-replies-bg` 等）即可，无需强依赖评论插件内部 DOM 结构。
5. 按需加载 KaTeX：根据 `entry.features.hasMath` 决定是否在 `<head>` 引入 KaTeX CSS，避免没有公式的文章加载额外样式。
