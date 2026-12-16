# Theme Development Guide

Rin themes render on the edge using **Sync Micro-JSX** from `@openrin/theme-sdk` (a zero-VDOM string template runtime) paired with `.less` stylesheets bundled by Vite. The official community masonry theme [`openRin/theme-shiue`](https://github.com/openRin/theme-shiue) is built as a standalone repository using this exact SDK.

---

## Project Setup

### Directory Layout

```text
my-rin-theme/
├── rin-plugin.json
├── package.json
├── tsconfig.json
└── src/
    ├── meta.ts          # ThemeMetadata + settingsSchema (lightweight metadata)
    ├── index.ts         # defineTheme(...) exporting RinTheme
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

### `package.json` & `tsconfig.json`

```bash
bun add -D @openrin/theme-sdk @openrin/contracts @openrin/i18n @openrin/ui lucide
```

Configure `jsxImportSource` in `tsconfig.json`:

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

> **Why split `meta.ts` from `index.ts`?**
> `/api/v1/site` and Admin settings only need `ThemeMetadata` (name, version, `settingsSchema`). Splitting `meta.ts` keeps the API Worker bundle tiny while SSR lazy-loads `src/index.ts` on demand via `loadCommunityTheme()`.

---

## Theme Settings: `ThemeSettingsSchema`

Declaring `settingsSchema` in `meta.ts` automatically generates controls in **Admin → Appearance**. Before rendering, `resolveThemeSettings()` validates overrides against the schema and exposes the resolved values on `site.themeSettings`.

| `type` | Key Properties | Behavior & Validation |
| :--- | :--- | :--- |
| `"color"` | `defaultValue: "#d61c59"` | Hex color (`#RGB`, `#RRGGBB`, `#RRGGBBAA`) |
| `"select"` | `options: [{ label, value }]`, `defaultValue` | Select dropdown; falls back to `defaultValue` if value is not in `options` |
| `"boolean"` | `defaultValue: true` | Toggle switch |
| `"number"` | `defaultValue: 4` | Finite number |
| `"text"` | `defaultValue: "2020"` | Plain text input |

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

## Required Pages & ViewModels

`defineTheme({ ...themeMeta, Layout: BaseLayout, pages: { ... } })` requires a shared `Layout` component (used by plugin SSR pages to inherit the active theme chrome) alongside the theme page components. Each receives `{ model, slots, render }` (`ThemePageProps<TModel, TSlots>`):

| Page | `model` Type | `slots` Type | Key Fields |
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

### Slots Contract (Always Render Them)

Rin injects interactive islands and analytics hooks through `slots`:

- `slots.headerActions` (all pages): locale switcher menu + light/dark mode toggle.
- `slots.entryMeta` (`Entry`): `<span data-rin-visit-entry ...>` element used by `enhancer.ts` to post `POST /api/v1/analytics/visit` and live-update PV/UV counts.
- `slots.afterContent` (`Entry`): static comments list + `Comments` island.
- `slots.friendApply` (`Friends`): `FriendApply` island.
- `slots.searchIsland` (`Search`): `Search` island.

### `ThemeRenderContext` (`render`)

- `render.origin` / `render.pathname`: used for `<link rel="canonical">` and `hreflang` URLs.
- `render.headAssets`: base CSS, active theme CSS (from `rin-plugin.json` `styles`), module CSS, and island `modulepreload` tags — **place inside `<head>`**.
- `render.headExtra`: community module `headHtml()` + `<meta name="rin-visit-path" ... />` — **place inside `<head>`**.
- `render.bodyEndAssets`: `enhancer.js` and `islands.js` (already marked `data-cfasync="false"`) — **place before `</body>`**.
- `render.bodyEndExtra`: community module `bodyEndHtml()` + prose-enhance markers — **place before `</body>`**.

---

## `@openrin/theme-sdk` Primitives & Helpers

### Layout & UI Primitives

| Component | Key Props | Purpose |
| :--- | :--- | :--- |
| `Row` / `Column` | `gap`, `align`, `justify`, `wrap`, `as` | Flex row/column primitives |
| `Grid` / `Masonry` | `cols` (`1\|2\|3\|4\|"auto"`), `gap` | CSS Grid & Masonry containers |
| `Container` / `Surface` | `size` (`sm\|md\|lg\|xl\|full`), `variant`, `padding` | Max-width container & card surface |
| `Text` / `Badge` / `Spacer` | `tone`, `size`, `weight`, `truncate`, `clamp` | Typography & badges |
| `RinImage` | `src`, `size` (`xs\|sm\|md\|lg`), `sizes`, `variants`, `loading` | Emits responsive `srcset` + `data-rin-original-src` fallback |
| `Avatar` | `src`, `name`, `size` (`sm\|md\|lg`) | Avatar with initial fallback |
| `Icon` | `icon` (`IconNode` from `lucide`), `size`, `strokeWidth` | Renders Lucide icons (never hand-write `<svg>`) |
| `RinEmptyState` | `title`, `description`, `action` | Empty-state placeholder |
| `InlineScript` / `InlineStyle` | `code` / `css` | `InlineScript` emits `data-cfasync="false"` to bypass Cloudflare Rocket Loader |
| `RawHtml` | `html` | Injects trusted HTML already processed by `sanitizeRenderedHtml` |

### Routing & Content Helpers

- `buildLocalizedPath(path, locale, defaultLocale)` (`@openrin/i18n/routing`): builds locale-aware internal links.
- `rewriteResponsiveImagesInHtml(entry.renderedHtml, "lg")` (`@openrin/contracts/lite`): rewrites article `<img>` tags to responsive variants with original-source fallback.
- `site.t(key, params)`: built-in i18n translator (`nav.home`, `entry.publishedOn`, `entry.readingTime`, etc.).

---

## Production Best Practices

1. **Favicon & `<head>` Hygiene**:
   - When `site.siteFavicon` is empty, emit `<link rel="icon" href="data:," />` so browsers never fall back to `/favicon.ico`.
   - When set, infer MIME type (`.webp`, `.png`, `.svg`, `.ico`) and emit both `<link rel="icon">` and `<link rel="apple-touch-icon">`.
2. **Dark Mode Without Flash**:
   - Place an early `<InlineScript>` in `<head>` reading `localStorage.getItem("rin-theme-mode")` (`"light" | "dark" | "auto"`) and toggling `html.dark` + `data-color-mode`.
3. **Prose & Code Blocks**:
   - Apply `class="rin-prose"` on article content to inherit typography, tables, KaTeX, Mermaid, and code block styling from `@openrin/ui/styles/tokens.less`.
   - `enhancer.ts` automatically wraps `.rin-prose pre` in `.rin-code-block` and pins `.rin-copy-btn` to the top-right corner.
4. **Conditional KaTeX CSS**:
   - Load KaTeX stylesheet only when `entry.features.hasMath` is `true`.
