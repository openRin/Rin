# Rin Classic Theme

`classic` is Rin's default zero-framework SSR theme featuring a floating or compact navbar, soft canvas, borderless rounded cards, responsive TOC, and a built-in light/system/dark toggle.

**Theme ID**: `classic` · **Default**: Yes · **Admin Entry**: Settings → Appearance · **Optional Bindings**: None

- **11 complete page templates**: Covers Home, Entry, Archive, Tags, TagDetail, Categories, CategoryDetail, Moments, Friends, Search, and NotFound.
- **Built-in theme toggle**: Footer provides a 3-state appearance switcher (`builtInThemeToggle: true`) with flash-free head script.
- **9 visual settings**: Customize accent color, header style & subtitle, scroll behavior, feed layout, card style, covers, and dark-mode SVG inversion with zero code.
- **Strict theme boundary**: Imports only `@openrin/jsx`, `@openrin/ui/ssr`, `@openrin/theme-sdk`, `@openrin/i18n`, `@openrin/contracts`, and `lucide`.

![Rin Classic theme homepage preview](/screenshots/classic-home.webp)

## Theme Options (9 Settings)

Configure and persist these under **Admin → Settings → Appearance**:

| Key | Type | Default | Values / Notes |
| :--- | :--- | :--- | :--- |
| `accentColor` | `color` | `#fc466b` | Primary accent color; derives hover/active and RGB CSS vars |
| `headerLayout` | `select` | `classic` | `classic` (floating bar) / `compact` (single row) |
| `showCompactDescription` | `boolean` | `false` | Show the site description below the title in the desktop compact single-row header |
| `headerBehavior` | `select` | `fixed` | `fixed` / `static` / `reveal` (show on scroll up) |
| `feedLayout` | `select` | `list` | `list` (single column) / `masonry` (2-column grid) |
| `feedCardVariant` | `select` | `default` | `default` (classic card) / `editorial` (editorial card) |
| `showCoverInList` | `boolean` | `true` | Show cover images on feed cards (never rendered inside entry detail pages) |
| `invertSvgLogoInDark` | `boolean` | `true` | Invert monochrome `.svg` site logos automatically in dark mode |
| `showAdminEntry` | `boolean` | `true` | Show quick link to Admin in the header |

![Admin Theme Appearance settings panel](/screenshots/admin-appearance.webp)

<details>
<summary>Developer Reference (11 Pages, builtInThemeToggle & Slots)</summary>

### Exported Pages (`packages/theme-classic/src/index.ts`)

- `Layout`: `BaseLayout` (with inline `HEAD_THEME_SCRIPT` and lightweight `BODY_ENHANCE_SCRIPT`)
- 11 pages: `Home`, `Entry`, `Archive`, `Tags`, `TagDetail`, `Categories`, `CategoryDetail`, `Moments`, `Friends`, `Search`, `NotFound`

### `builtInThemeToggle: true` Contract

`src/meta.ts` declares `builtInThemeToggle: true`. Because `ClassicFooter` already renders a 3-state switcher persisted to `localStorage.getItem("rin-theme-mode")`, the host passes `showThemeToggle={false}` to `headerActions` so users never see duplicate controls.

### Slot Mount Points

| Slot / Render Prop | Location | Typical Provider |
| :--- | :--- | :--- |
| `render.headAssets` / `render.headExtra` | `BaseLayout` `<head>` | Stylesheets, `analytics-insights` Meta Beacon |
| `slots.headerActions` | `ClassicHeader` | Locale switcher & header actions |
| `slots.entryMeta` | `Entry` meta row | `analytics` PV/UV counter |
| `slots.afterContent` | `Entry` below article | `comments` thread |
| `render.bodyEndAssets` / `render.bodyEndExtra` | `BaseLayout` before `</body>` | `enhancer.js` and plugin islands |

### Forking Classic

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
