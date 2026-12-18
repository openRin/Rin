# Theme Development

Rin themes render HTML at the edge using Sync JSX from `@openrin/theme-sdk` paired with `.less` stylesheets compiled by Vite. The official masonry theme [`openRin/theme-shiue`](https://github.com/openRin/theme-shiue) is built in its own repository using this SDK.

## Project Setup

### Directory Layout

```text
my-rin-theme/
├── rin.plugin.json
├── package.json
├── tsconfig.json
└── src/
    ├── meta.ts          # ThemeMetadata + settingsSchema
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

### Dependencies and `tsconfig.json`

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
    "jsxImportSource": "@openrin/jsx"
  }
}
```

### Manifest `rin.plugin.json`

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

Keeping `meta.ts` separate from `index.ts` lets `/api/v1/site` and Admin settings read the theme name, version, and settings schema without loading the full page components until an SSR request needs them.

## Theme Settings

Declaring `settingsSchema` in `meta.ts` automatically generates controls under **Admin → Appearance**. Before rendering, Rin validates saved overrides against the schema and exposes the resolved values on `site.themeSettings`.

| `type` | Key Properties | Behavior & Validation |
| :--- | :--- | :--- |
| `"color"` | `defaultValue: "#d61c59"` | Hex color (`#RGB`, `#RRGGBB`, `#RRGGBBAA`) |
| `"select"` | `options: [{ label, value }]`, `defaultValue` | Select dropdown; falls back to `defaultValue` if not in `options` |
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

## Required Pages & ViewModels

`defineTheme({ ...themeMeta, Layout: BaseLayout, pages: { ... } })` requires a shared `Layout` component (so plugin SSR pages inherit the active theme's header and footer) alongside the 9 page components. Each page receives `{ model, slots, render }` (`ThemePageProps<TModel, TSlots>`):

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

### Slots Contract

Rin injects interactive widgets and analytics hooks through `slots`, so make sure your theme renders all of them:

- `slots.headerActions` (all pages): locale switcher menu and light/dark mode toggle.
- `slots.entryMeta` (`Entry`): view and visitor counter element updated automatically by the frontend script.
- `slots.beforeContent` (`Entry`, from `entry:before-content`): area immediately above article prose.
- `slots.afterProse` (`Entry`, from `entry:after-prose`): inside `<article>` right below `.rin-prose` and above tags, author, and comments—ideal for license notices, sponsorship cards, or related links.
- `slots.afterContent` (`Entry`, from `entry:after-content`): static comments list and the `Comments` island.
- `slots.friendApply` (`Friends`): `FriendApply` island.
- `slots.searchIsland` (`Search`): `Search` island.

### `ThemeRenderContext` (`render`)

- `render.origin` / `render.pathname`: current origin and path for `<link rel="canonical">` and `hreflang` links.
- `render.headAssets`: base CSS, active theme CSS, module CSS, and preload tags; place inside `<head>`.
- `render.headExtra`: plugin `headHtml()` output and the analytics meta tag; place inside `<head>`.
- `render.bodyEndAssets`: `enhancer.js` and `islands.js` (already marked `data-cfasync="false"`); place before `</body>`.
- `render.bodyEndExtra`: plugin `bodyEndHtml()` output and prose enhancement markers; place before `</body>`.

## `@openrin/theme-sdk` Primitives & Helpers

### Layout & UI Primitives

| Component | Key Props | Purpose |
| :--- | :--- | :--- |
| `Row` / `Column` | `gap`, `align`, `justify`, `wrap`, `as` | Flex row and column primitives |
| `Grid` / `Masonry` | `cols` (`1\|2\|3\|4\|"auto"`), `gap` | CSS Grid and Masonry containers |
| `Container` / `Surface` | `size` (`sm\|md\|lg\|xl\|full`), `variant`, `padding` | Max-width container and card surface |
| `Text` / `Badge` / `Spacer` | `tone`, `size`, `weight`, `truncate`, `clamp` | Typography and badges |
| `RinImage` | `src`, `size` (`xs\|sm\|md\|lg`), `sizes`, `variants`, `loading` | Emits responsive `srcset` and original-source fallback |
| `Avatar` | `src`, `name`, `size` (`sm\|md\|lg`) | Avatar with initial fallback |
| `Icon` | `icon` (`IconNode` from `lucide`), `size`, `strokeWidth` | Renders Lucide icons (never hand-write `<svg>`) |
| `RinEmptyState` | `title`, `description`, `action` | Empty-state placeholder |
| `InlineScript` / `InlineStyle` | `code` / `css` | `InlineScript` adds `data-cfasync="false"` to bypass Cloudflare Rocket Loader |
| `RawHtml` | `html` | Inserts trusted HTML already passed through `sanitizeRenderedHtml` |

### Routing, Navigation & Content Helpers

- `site.navItems` (`ThemeNavItem[]` with `{ label, href, active?, external?, iconSvg?, iconUrl?, activeIconSvg?, activeIconUrl?, iconOnly?, tooltip? }`): resolved from **Settings → Navigation Menu** and plugin-registered items; when an item is active and has an `activeIcon`, `iconSvg`/`iconUrl` automatically resolve to the active-state icon. When `item.external` is `true`, render links with `target="_blank"` and `rel="noopener noreferrer"`; use `.rin-nav-icon`, `.rin-nav-label-sr`, and `data-rin-tooltip` to render optional icons, icon-only desktop links, and CSS hover tooltips (keeping labels visible in mobile drawers).
- `buildLocalizedPath(path, locale, defaultLocale)` (`@openrin/i18n/routing`): builds locale-aware internal links.
- `buildPaginationHref(basePath, page, query?)` (`@openrin/theme-sdk`): builds canonical pagination URLs (omitting `?page=1` for edge cache canonicalization).
- `rewriteResponsiveImagesInHtml(entry.renderedHtml, "lg")` (`@openrin/contracts/lite`): rewrites article `<img>` tags to responsive variants with original-source fallback.
- `site.t(key, params)`: built-in i18n translator (`nav.home`, `entry.publishedOn`, `entry.readingTime`, etc.).

## Production Details

1. Favicon handling: When `site.siteFavicon` is empty, emit `<link rel="icon" href="data:," />` so browsers do not fall back to `/favicon.ico`. When set, infer the MIME type and emit both `<link rel="icon">` and `<link rel="apple-touch-icon">`.
2. Dark mode without flash: Place an early `<InlineScript>` in `<head>` that reads `localStorage.getItem("rin-theme-mode")` (`"light" | "dark" | "auto"`) and toggles `html.dark` and `data-color-mode`.
3. Prose and code blocks: Add `class="rin-prose"` on article content to inherit typography, tables, KaTeX, Mermaid, and code block styling. The frontend enhancer wraps `.rin-prose pre` blocks and adds copy buttons automatically.
4. Design tokens and comment theming: Reference global `var(--rin-*)` custom properties directly in theme `.less` files without bare `@import "@openrin/ui/styles/*.less"`. Customize comment appearance via `--rin-comment-*` CSS variables (e.g., `--rin-comment-card-bg`, `--rin-comment-card-border`, `--rin-comment-replies-bg`) rather than coupling to internal comment DOM structure.
5. Conditional KaTeX CSS: Load the KaTeX stylesheet only when `entry.features.hasMath` is `true`.
