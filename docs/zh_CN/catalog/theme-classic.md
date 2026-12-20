# Rin Classic 主题

`classic` 是 Rin 的默认零框架 SSR 主题，采用悬浮/紧凑双导航栏、柔和画布、无边框圆角卡片、响应式目录与内置三态明暗模式切换。

**主题 ID**：`classic` · **默认启用**：是 · **后台入口**：设置 → 主题外观 · **可选绑定**：无

- **11 个完整页面模板**：覆盖首页、文章、归档、标签、标签详情、分类、分类详情、随笔、友链、搜索与 404。
- **内置三态外观切换**：页脚提供浅色 / 跟随系统 / 深色切换器（`builtInThemeToggle: true`），首屏同步防闪烁。
- **9 项可视主题选项**：无需改代码即可调整强调色、顶栏样式与副标题、滚动行为、卡片布局、封面与深色 SVG 反色。
- **严格依赖边界**：仅依赖 `@openrin/jsx`、`@openrin/ui/ssr`、`@openrin/theme-sdk`、`@openrin/i18n`、`@openrin/contracts` 与 `lucide`。

![Rin Classic 主题首页预览](/screenshots/classic-home.webp)

## 主题外观设置（9 项）

前往 **管理后台 → 设置 → 主题外观** 即可实时调整并持久化：

| 键名（`key`） | 类型 | 默认值 | 可选值 / 说明 |
| :--- | :--- | :--- | :--- |
| `accentColor` | `color` | `#fc466b` | 主题主强调色，自动推导 hover/active 与 RGB 变量 |
| `headerLayout` | `select` | `classic` | `classic`（悬浮圆角栏）/ `compact`（紧凑单行） |
| `showCompactDescription` | `boolean` | `false` | 桌面端使用 `compact` 紧凑单行顶栏时，是否在站点名称下方显示站点简介 |
| `headerBehavior` | `select` | `fixed` | `fixed`（固定顶部）/ `static`（随页面滚动）/ `reveal`（上滑显示） |
| `feedLayout` | `select` | `list` | `list`（单栏列表）/ `masonry`（双列网格） |
| `feedCardVariant` | `select` | `default` | `default`（经典卡片）/ `editorial`（杂志卡片） |
| `showCoverInList` | `boolean` | `true` | 是否在首页/标签等文章列表卡片中显示封面图（详情页永不渲染封面图） |
| `invertSvgLogoInDark` | `boolean` | `true` | 深色模式下自动反色单色 `.svg` 站点图标 |
| `showAdminEntry` | `boolean` | `true` | 是否在顶栏显示管理后台快捷入口图标 |

![管理后台主题外观设置面板](/screenshots/admin-appearance.webp)

<details>
<summary>开发者参考（11 个页面、builtInThemeToggle 与插槽契约）</summary>

### 导出页面（`packages/theme-classic/src/index.ts`）

- `Layout`：`BaseLayout`（含 `HEAD_THEME_SCRIPT` 首屏防闪烁与轻量 `BODY_ENHANCE_SCRIPT` 原生交互脚本）
- 11 个页面：`Home`、`Entry`、`Archive`、`Tags`、`TagDetail`、`Categories`、`CategoryDetail`、`Moments`、`Friends`、`Search`、`NotFound`

### `builtInThemeToggle: true` 契约

`src/meta.ts` 声明了 `builtInThemeToggle: true`。因为 `ClassicFooter` 已内置三态主题切换并绑定 `localStorage.getItem("rin-theme-mode")`，宿主渲染公共 `headerActions` 时会自动传入 `showThemeToggle={false}`，避免顶栏与页脚出现两套重复切换控件。

### 插槽挂载点

| 插槽 / 属性 | 挂载位置 | 典型提供方 |
| :--- | :--- | :--- |
| `render.headAssets` / `render.headExtra` | `BaseLayout` `<head>` | 样式表、`analytics-insights` Meta Beacon |
| `slots.headerActions` | `ClassicHeader` | 语言切换器与顶栏操作 |
| `slots.entryMeta` | `Entry` 元信息行 | `analytics` PV/UV 计数器 |
| `slots.afterContent` | `Entry` 正文下方 | `comments` 评论区 |
| `render.bodyEndAssets` / `render.bodyEndExtra` | `BaseLayout` `</body>` 前 | `enhancer.js` 与插件 Island 脚本 |

### 基于 Classic 派生自定义主题

```ts
import { defineTheme } from "@openrin/theme-sdk";
import { themeClassic } from "@openrin/theme-classic";

export default defineTheme({
  ...themeClassic,
  id: "my-classic-fork",
  name: "My Classic Fork",
  builtInThemeToggle: true,
});
```

</details>
