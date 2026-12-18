# Rin Classic Theme

`classic` (`@openrin/theme-classic`) is Rin's built-in default zero-framework SSR theme. Written with `@openrin/jsx` Sync Micro-JSX, `@openrin/ui/ssr` layout primitives, and pure Less stylesheets, it delivers floating or compact headers, soft canvases, borderless rounded cards, scroll-synced TOC highlighting, and a built-in tri-state color mode switcher.

## Architecture & Directory Layout

Source lives in `packages/theme-classic/` and strictly respects Rin's theme boundary (only importing `@openrin/jsx`, `@openrin/ui/ssr`, `@openrin/theme-sdk`, `@openrin/i18n`, `@openrin/contracts`, and `lucide`—never Vue, D1, or `cloudflare:workers`):

```text
packages/theme-classic/
├── rin.plugin.json
├── package.json
└── src/
    ├── index.ts                     # defineTheme entry: Layout, 9 page components & stylesheet asset
    ├── meta.ts                      # Lightweight metadata (builtInThemeToggle: true, settingsSchema)
    ├── settings.ts                  # 9 theme settings definitions
    ├── theme-color.ts               # Hex accent validator & hover/active/RGB palette derivation
    ├── labels.ts                    # Theme-local i18n strings (skip link, TOC, RSS, appearance)
    ├── types.ts                     # View model & slot types
    ├── layouts/
    │   └── BaseLayout.tsx           # HTML shell, SEO/OG/hreflang, anti-FOUC script & client behaviors
    ├── components/
    │   ├── ClassicHeader.tsx        # Floating pill & compact header modes + mobile drawer
    │   ├── ClassicFooter.tsx        # Copyright, RSS/Atom/JSON popover & tri-state theme toggle
    │   └── FeedCard.tsx             # default / editorial post card variants
    ├── pages/
    │   ├── Home.tsx                 # List / 2-column feed with pagination
    │   ├── Entry.tsx                # Post/page view, collapsible TOC, AI summary & plugin slots
    │   ├── Archive.tsx              # Yearly archive
    │   ├── Tags.tsx                 # Tag cloud
    │   ├── TagDetail.tsx            # Single-tag listing
    │   ├── Moments.tsx              # Moments stream
    │   ├── Friends.tsx              # Friend links page
    │   ├── Search.tsx               # Full-text search page
    │   └── NotFound.tsx             # 404 page
    └── styles/
        ├── classic.less             # Stylesheet entry point
        ├── _tokens-base.less        # Light/dark design tokens
        ├── _header-nav.less         # Header & mobile drawer styles
        ├── _layout-misc.less        # Shell, footer & helper styles
        ├── _feed-cards.less         # Card list & editorial variants
        ├── _entry-detail.less       # Entry typography, TOC & AI summary box
        └── _pages.less              # Archive, tags, moments, friends & search styles
```

### Zero-Framework Client Enhancements (`BaseLayout.tsx`)

`BaseLayout` inlines two small vanilla JS blocks:

1. **`HEAD_THEME_SCRIPT` (anti-FOUC)**: Runs synchronously in `<head>` to read `localStorage.getItem("rin-theme-mode")` (`light` / `dark` / `auto`) and set `html.dataset.colorPreference`, `html.dataset.colorMode`, and `.dark` before first paint.
2. **`BODY_ENHANCE_SCRIPT`**: Wires up the footer tri-state switcher (`button[data-classic-mode]`), `prefers-color-scheme` changes, `data-behavior="reveal"` scroll hide/show, `--header-scroll-offset` via `ResizeObserver`, mobile menu drawer + Escape handling, desktop TOC `IntersectionObserver` scroll-spy, outside-click dismissal for the RSS `<details>` popover, and a triple-click copyright shortcut to `/admin/` (`data-classic-secret-admin`).

## Manifest, Metadata & Settings Schema

### `rin.plugin.json`

| Field | Value |
| --- | --- |
| `manifestVersion` | `2` |
| `id` | `classic` |
| `kind` | `theme` |
| `defaultEnabled` | `true` |
| `locked` | `false` |
| `entry` | `./src/index.ts` |
| `meta` | `./src/meta.ts` |
| `styles` | `./src/styles/classic.less` |

### The `builtInThemeToggle: true` Contract

`src/meta.ts` sets `builtInThemeToggle: true`. When `@openrin/web-host/ssr/page-registry.js` builds the shared `headerActions` slot:

```tsx
<HeaderActions site={site} showThemeToggle={!theme.builtInThemeToggle} />
```

Because `Rin Classic` renders its own tri-state (Light / System / Dark) appearance toggle in `ClassicFooter.tsx` backed by `rin-theme-mode`, setting `builtInThemeToggle: true` instructs the host to omit the default top-bar theme toggle so visitors never see duplicate controls.

### Theme Settings Schema (`src/settings.ts`)

Rendered automatically in **Admin -> Settings -> Theme**:

| Key | Type | Default | Options / Description |
| --- | --- | --- | --- |
| `accentColor` | `color` | `#fc466b` | Primary accent color; `resolveClassicPalette` computes `--classic-theme`, `--classic-theme-rgb`, `--classic-theme-hover` (30% darker), `--classic-theme-active` (40% darker), and `--rin-accent`. |
| `headerLayout` | `select` | `classic` | `classic` (Floating Bar) or `compact` (Compact top bar). |
| `headerBehavior` | `select` | `fixed` | `fixed`, `static`, or `reveal` (Hide on scroll down, reveal on scroll up). |
| `feedLayout` | `select` | `list` | `list` (Card List) or `masonry` (Two-Column Grid). |
| `feedCardVariant` | `select` | `default` | `default` (Default Card) or `editorial` (Editorial Card). |
| `showCoverInList` | `boolean` | `true` | Show cover images on post list cards. |
| `showCoverInEntry` | `boolean` | `false` | Show cover image at the top of entry detail pages. |
| `invertSvgLogoInDark` | `boolean` | `true` | Automatically invert `.svg` site avatars in dark mode. |
| `showAdminEntry` | `boolean` | `true` | Show visible Admin links in header and footer (when hidden, triple-clicking the footer copyright still navigates to `/admin/`). |

## SSR Slots & Host Integration

`Rin Classic` exposes all standard Rin theme slots:

| Slot / Render Prop | Placement | Typical Provider |
| --- | --- | --- |
| `render.headAssets` / `render.headExtra` | `BaseLayout` `<head>` | Compiled CSS, `analytics-insights` `rin-beacon-url` meta tags |
| `slots.headerActions` | `ClassicHeader` controls | Locale switcher & plugin header controls |
| `slots.entryMeta` | `Entry` metadata bar above title | `analytics` PV/UV counter (`data-rin-beacon-url`) |
| `slots.afterContent` | Below `Entry` article inside `.classic-panel` | `comments` plugin |
| `render.bodyEndAssets` / `render.bodyEndExtra` | Before `</body>` | `enhancer.js` (Shiki/KaTeX/Mermaid/Lightbox/Beacon) & plugin islands |

## Database Tables & Migrations

None. Active theme selection and per-theme setting values are persisted by the `themes` plugin inside `site_settings`.

## Customization & Development

### Extending or Forking `Rin Classic`

```ts
import { defineTheme } from "@openrin/theme-sdk";
import { themeClassic } from "@openrin/theme-classic";

export default defineTheme({
  ...themeClassic,
  id: "my-classic-fork",
  name: "My Classic Fork",
  // Keep builtInThemeToggle: true, or set false to use the host header toggle
  builtInThemeToggle: true,
});
```

### Type-Checking & Tests

```bash
bun --cwd packages/theme-classic run check
bun --cwd packages/theme-classic run test
```
