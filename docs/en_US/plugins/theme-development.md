# Theme Development

Rin themes render HTML synchronously at the edge with `@openrin/theme-sdk` and Vite-compiled `.less` stylesheets. Both the built-in **Rin Classic** theme and standalone [`openRin/theme-shiue`](https://github.com/openRin/theme-shiue) are built on this SDK.

## Project Setup

### Dependencies & TypeScript Config

```bash
bun add -D @openrin/theme-sdk @openrin/contracts @openrin/i18n @openrin/ui lucide
```

Configure JSX in `tsconfig.json`:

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

### Manifest `rin.plugin.json` (Flat Manifest v2)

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

> Split `meta.ts` from `index.ts`: Admin settings and `/api/v1/site` only need metadata and `settingsSchema`, deferring full page templates until SSR renders.

## Minimal Runnable Skeleton (`defineTheme` + `BaseLayout.tsx`)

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
// ...Archive / Tags / TagDetail / Moments / Friends / Search / NotFound (optional Categories / CategoryDetail)

export default defineTheme({
  ...themeMeta,
  Layout: BaseLayout,
  pages: { Home, Entry /* ...remaining pages */ },
});
```

## Theme Settings (`settingsSchema`)

Declare `settingsSchema` in `meta.ts` and Admin automatically renders the form under **Settings → Appearance**, passing validated values in `site.themeSettings`. Always use `defaultValue` for defaults:

| `type` | Common Props | Notes |
| :--- | :--- | :--- |
| `"color"` | `defaultValue: "#d61c59"` | Hex color (`#RGB` / `#RRGGBB` / `#RRGGBBAA`) |
| `"select"` | `options: [{ label, value }]`, `defaultValue` | Dropdown validated against `options` |
| `"boolean"` | `defaultValue: true` | Toggle switch |
| `"number"` | `defaultValue: 4` | Numeric input |
| `"text"` | `defaultValue: "2020"` | Plain text input |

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
  builtInThemeToggle: false, // Set true if your theme renders its own toggle
  settingsSchema,
};

export default themeMeta;
```

## Pages, Slots & Render Context

### Required & Optional Page Components

Each page receives `{ model, slots, render }` (`ThemePageProps<TModel, TSlots>`):

| Page | `model` Type | `slots` Type | Key Fields |
| :--- | :--- | :--- | :--- |
| `Home` | `HomePageViewModel` | `ThemeBaseSlots` | `site`, `entries`, `total`, `page`, `pageSize` |
| `Entry` | `EntryPageViewModel` | `EntryPageSlots` | `site`, `entry`, `stats`, `comments` |
| `Archive` | `ArchivePageViewModel` | `ThemeBaseSlots` | `site`, `groups: Array<{ year, entries }>` |
| `Tags` | `TagsPageViewModel` | `ThemeBaseSlots` | `site`, `tags: TagDTO[]` |
| `TagDetail` | `TagDetailPageViewModel` | `ThemeBaseSlots` | `site`, `tagSlug`, `tagName`, `entries` |
| `Categories` / `CategoryDetail` (optional) | `CategoriesPageViewModel` / `CategoryDetailPageViewModel` | `ThemeBaseSlots` | Tree list / `ancestors`, `children`, `entries` |
| `Moments` | `MomentsPageViewModel` | `ThemeBaseSlots` | `site`, `moments: MomentDTO[]`, `total` |
| `Friends` | `FriendsPageViewModel` | `FriendsPageSlots` | `site`, `friends: FriendDTO[]`, `noticeHtml` |
| `Search` | `SearchPageViewModel` | `SearchPageSlots` | `site`, `initialQuery` |
| `NotFound` | `NotFoundPageViewModel` | `ThemeBaseSlots` | `site`, `path` |

### Slots & `render` Context

- `slots.headerActions` (all pages): Locale switcher & theme toggle (auto-hidden when `builtInThemeToggle: true`).
- `slots.entryMeta` (`Entry`): PV/UV beacon counter.
- `slots.beforeContent` / `slots.afterProse` / `slots.afterContent` (`Entry`): Above article, below prose (before comments), and comments area.
- `slots.friendApply` (`Friends`): Self-service application island; `slots.searchIsland` (`Search`): Full-text search island.
- `render`: `origin`, `pathname`, `headAssets`, `headExtra` (`<head>`), `bodyEndAssets`, `bodyEndExtra` (before `</body>`).

## `ThemeNavItem` & Utilities

`site.navItems` merges **Settings → Navigation** with plugin nav items:

| Field | Description |
| :--- | :--- |
| `label` / `href` / `active?` | Display text, URL, and active state |
| `external?` | When `true`, render `target="_blank" rel="noopener noreferrer"` |
| `iconSvg?` / `iconUrl?` | Nav icon (auto-swaps to `activeIconSvg`/`activeIconUrl` when active) |
| `iconOnly?` / `tooltip?` | Supports icon-only mode and hover tooltips via `.rin-nav-icon`, `.rin-nav-label-sr`, and `data-rin-tooltip` |

Common helpers & primitives:
- **Primitives** (`@openrin/theme-sdk` / `@openrin/ui/ssr`): `Row`, `Column`, `Grid`, `Masonry`, `Container`, `Surface`, `Text`, `Badge`, `RinImage`, `Avatar`, `Icon` (with `lucide`), `InlineScript` (auto `data-cfasync="false"`), `RawHtml`.
- **Routing & pagination**: `buildLocalizedPath(path, locale, defaultLocale)` (`@openrin/i18n/routing`), `buildPaginationHref(basePath, page, query?)` (`@openrin/theme-sdk`).
- **Responsive HTML images**: `rewriteResponsiveImagesInHtml(entry.renderedHtml, "lg")` (`@openrin/contracts/lite`).

## Styling & Polish

1. **Favicon**: Emit `<link rel="icon" href="data:," />` when `site.siteFavicon` is empty to prevent 404 requests for `/favicon.ico`.
2. **Flash-free dark mode**: Run an `<InlineScript>` in `<head>` reading `localStorage.getItem("rin-theme-mode")` to sync `html.dark` and `data-color-mode`.
3. **Prose & comments**: Wrap article bodies in `class="rin-prose"` to inherit highlighting, KaTeX, Mermaid, and table styles; load KaTeX CSS only when `entry.features.hasMath` is true.
4. **Token boundary**: Consume global `var(--rin-*)` CSS custom properties directly—**never** write bare `@import "@openrin/ui/styles/*.less"`. Override `--rin-comment-*` variables to theme comments.
