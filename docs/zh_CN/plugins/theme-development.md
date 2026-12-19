# 主题开发指南

Rin 主题基于 `@openrin/theme-sdk` 的同步 JSX 引擎在边缘直接渲染 HTML，样式由 Vite 编译 `.less` 生成。官方瀑布流主题 [`openRin/theme-shiue`](https://github.com/openRin/theme-shiue) 与内置 **Rin Classic** 均基于这套 SDK 构建。

## 项目初始化

### 安装依赖与 JSX 配置

```bash
bun add -D @openrin/theme-sdk @openrin/contracts @openrin/i18n @openrin/ui lucide
```

在 `tsconfig.json` 中设置：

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

### 清单文件 `rin.plugin.json`（Manifest v2 扁平字段）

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

> 建议拆分 `meta.ts` 与 `index.ts`：后台设置页和 `/api/v1/site` 仅需读取名称、版本和 `settingsSchema`，拆分后只有真正渲染前台页面时才加载完整模板。

## 最小可运行骨架（`defineTheme` + `BaseLayout.tsx`）

```tsx
/** @jsxImportSource @openrin/jsx */
// src/layouts/BaseLayout.tsx
import { type ThemeLayoutProps } from "@openrin/theme-sdk";
import { Container } from "@openrin/ui/ssr";

export function BaseLayout({ site, render, headerActions, title, children }: ThemeLayoutProps) {
  return (
    <html lang={site.locale}>
      <head>
        <meta charset="utf-8" />
        <title>{title ? `${title} · ${site.siteName}` : site.siteName}</title>
        {render.headAssets}
        {render.headExtra}
      </head>
      <body>
        <header>
          <a href="/">{site.siteName}</a>
          {headerActions}
        </header>
        <main><Container>{children}</Container></main>
        {render.bodyEndAssets}
        {render.bodyEndExtra}
      </body>
    </html>
  );
}
```

```ts
// src/index.ts
import { defineTheme } from "@openrin/theme-sdk";
import { BaseLayout } from "./layouts/BaseLayout.tsx";
import themeMeta from "./meta.ts";
import { Home } from "./pages/Home.tsx";
import { Entry } from "./pages/Entry.tsx";
// ...Archive / Tags / TagDetail / Moments / Friends / Search / NotFound（可选 Categories / CategoryDetail）

export default defineTheme({
  ...themeMeta,
  Layout: BaseLayout,
  pages: { Home, Entry /* ...其余页面 */ },
});
```

## 主题配置项（`settingsSchema`）

在 `meta.ts` 中声明 `settingsSchema` 后，**管理后台 → 主题外观** 会自动生成表单，并在校验后注入 `site.themeSettings`。所有字段统一使用 `defaultValue` 指定默认值：

| `type` | 常用属性 | 说明 |
| :--- | :--- | :--- |
| `"color"` | `defaultValue: "#d61c59"` | 十六进制颜色（`#RGB` / `#RRGGBB` / `#RRGGBBAA`） |
| `"select"` | `options: [{ label, value }]`, `defaultValue` | 下拉选择，自动校验合法值 |
| `"boolean"` | `defaultValue: true` | 开关控件 |
| `"number"` | `defaultValue: 4` | 数值输入 |
| `"text"` | `defaultValue: "2020"` | 纯文本输入 |

```ts
// src/meta.ts
import type { ThemeMetadata, ThemeSettingsSchema } from "@openrin/contracts/lite";

export const settingsSchema = [
  { key: "accentColor", label: "Accent Color", type: "color", defaultValue: "#d61c59" },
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
  { key: "showCoverInList", label: "Show Cover in List", type: "boolean", defaultValue: true },
] as const satisfies ThemeSettingsSchema;

export const themeMeta: ThemeMetadata = {
  id: "zen-nord",
  name: "Zen Nord",
  version: "1.0.0",
  description: "Minimalist edge SSR theme",
  author: "Your Name",
  builtInThemeToggle: false, // 主题自带三态切换器时设为 true
  settingsSchema,
};

export default themeMeta;
```

## 页面组件、插槽与渲染上下文

### 必需与可选页面组件

每个页面组件接收 `{ model, slots, render }`（`ThemePageProps<TModel, TSlots>`）：

| 页面组件 | `model` 类型 | `slots` 类型 | 主要字段 |
| :--- | :--- | :--- | :--- |
| `Home` | `HomePageViewModel` | `ThemeBaseSlots` | `site`, `entries`, `total`, `page`, `pageSize` |
| `Entry` | `EntryPageViewModel` | `EntryPageSlots` | `site`, `entry`, `stats`, `comments` |
| `Archive` | `ArchivePageViewModel` | `ThemeBaseSlots` | `site`, `groups: Array<{ year, entries }>` |
| `Tags` | `TagsPageViewModel` | `ThemeBaseSlots` | `site`, `tags: TagDTO[]` |
| `TagDetail` | `TagDetailPageViewModel` | `ThemeBaseSlots` | `site`, `tagSlug`, `tagName`, `entries` |
| `Categories` / `CategoryDetail`（可选） | `CategoriesPageViewModel` / `CategoryDetailPageViewModel` | `ThemeBaseSlots` | 树形分类列表 / `ancestors`、`children`、`entries` |
| `Moments` | `MomentsPageViewModel` | `ThemeBaseSlots` | `site`, `moments: MomentDTO[]`, `total` |
| `Friends` | `FriendsPageViewModel` | `FriendsPageSlots` | `site`, `friends: FriendDTO[]`, `noticeHtml` |
| `Search` | `SearchPageViewModel` | `SearchPageSlots` | `site`, `initialQuery` |
| `NotFound` | `NotFoundPageViewModel` | `ThemeBaseSlots` | `site`, `path` |

### 插槽契约与 `render` 上下文

- `slots.headerActions`（全站）：语言切换器与主题切换按钮（`builtInThemeToggle: true` 时隐藏宿主默认切换按钮）。
- `slots.entryMeta`（`Entry`）：阅读量与访客数 Beacon 节点。
- `slots.beforeContent` / `slots.afterProse` / `slots.afterContent`（`Entry`）：正文上方、正文下方（评论前）与评论区。
- `slots.friendApply`（`Friends`）：友链自助申请表单；`slots.searchIsland`（`Search`）：全文搜索交互岛。
- `render`：`origin`、`pathname`、`headAssets`、`headExtra`（放 `<head>`）、`bodyEndAssets`、`bodyEndExtra`（放 `</body>` 前）。

## `ThemeNavItem` 与常用工具

`site.navItems` 合并了后台「站点设置 → 导航菜单」与插件导航项：

| 字段 | 说明 |
| :--- | :--- |
| `label` / `href` / `active?` | 展示文字、链接地址与当前激活态 |
| `external?` | 为 `true` 时应附加 `target="_blank" rel="noopener noreferrer"` |
| `iconSvg?` / `iconUrl?` | 导航图标（激活态且存在 `activeIconSvg`/`activeIconUrl` 时会自动替换） |
| `iconOnly?` / `tooltip?` | 配合 `.rin-nav-icon`、`.rin-nav-label-sr` 与 `data-rin-tooltip` 支持纯图标与悬停提示（移动端抽屉保留文字） |

常用工具与组件：
- **布局与原语**（`@openrin/theme-sdk` / `@openrin/ui/ssr`）：`Row`、`Column`、`Grid`、`Masonry`、`Container`、`Surface`、`Text`、`Badge`、`RinImage`、`Avatar`、`Icon`（配合 `lucide`）、`InlineScript`（自动附加 `data-cfasync="false"`）、`RawHtml`。
- **路径与分页**：`buildLocalizedPath(path, locale, defaultLocale)`（`@openrin/i18n/routing`）、`buildPaginationHref(basePath, page, query?)`（`@openrin/theme-sdk`）。
- **正文图片**：`rewriteResponsiveImagesInHtml(entry.renderedHtml, "lg")`（`@openrin/contracts/lite`）。

## 样式与页面细节

1. **Favicon**：`site.siteFavicon` 为空时输出 `<link rel="icon" href="data:," />`，避免浏览器请求不存在的 `/favicon.ico`。
2. **暗色防闪烁**：在 `<head>` 使用 `<InlineScript>` 读取 `localStorage.getItem("rin-theme-mode")`，同步切换 `html.dark` 与 `data-color-mode`。
3. **正文增强与评论区**：正文容器加上 `class="rin-prose"` 以继承代码高亮、KaTeX、Mermaid 与表格样式；按 `entry.features.hasMath` 按需加载 KaTeX CSS。
4. **样式变量边界**：直接使用全局 `var(--rin-*)` 变量，**禁止**裸写 `@import "@openrin/ui/styles/*.less"`；定制评论区外观请覆写 `--rin-comment-*` 变量。
