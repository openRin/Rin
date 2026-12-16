# Plugin Architecture & Manifest (`rin-plugin.json`)

Rin uses a **build-time static bundling + runtime toggle** plugin architecture. Every community **theme** and **feature module** is fetched, validated, and compiled into strongly typed registries during `bun run build`, then bundled directly into the Cloudflare Worker and static client assets. This keeps edge cold starts fast and avoids runtime supply-chain or subrequest overhead.

> When both `RIN_PLUGINS` and `RIN_FORCE_PLUGINS` are empty, Rin emits deterministic empty stubs with zero network calls and zero runtime bundle overhead.

---

## Build-Time Sync Pipeline

Whenever `bun run build` (or `bun scripts/fetch-plugins.ts`) runs, `scripts/lib/plugins.ts` executes four stages:

1. **Resolve Specs**: Combines `RIN_PLUGINS` (user-managed community plugins) and `RIN_FORCE_PLUGINS` (build-time locked modules).
2. **Fetch & Extract**:
   - GitHub specs download `https://codeload.github.com/<owner>/<repo>/tar.gz/<ref>` and extract safely into `.rin-plugins/plugin-<i>` (with path-traversal protection). Private repositories use `GITHUB_TOKEN`.
   - Local specs (`local:` / `file:`) are copied directly from the workspace path.
3. **Validate Manifest**: Reads `rin-plugin.json` at the plugin root (or monorepo subpath), validates it against `RinPluginManifestSchema` from `@openrin/contracts`, verifies all declared files (`entry`, `meta`, `adminEntry`, `styles`), and checks for ID collisions with built-ins.
4. **Emit Generated Registries**:
   - `apps/web/src/generated/plugins.ts`: exports `COMMUNITY_THEME_METADATA_LIST`, `loadCommunityTheme(activeThemeId)`, `COMMUNITY_MODULES`, and `FORCED_MODULE_IDS`.
   - `apps/web/src/generated/styles/*` and `apps/web/src/generated/plugin-styles.json`: generates `.less` / `.css` wrappers bundled by Vite.
   - `apps/admin/src/generated/plugins.ts`: exports `ADMIN_PLUGINS` for the Admin SPA.

### `RIN_PLUGINS` vs `RIN_FORCE_PLUGINS`

| Env Var | Purpose | Admin Modules UI | API Middleware / Route Guard |
| :--- | :--- | :--- | :--- |
| `RIN_PLUGINS` | Standard community themes or modules | Can be enabled/disabled in **Admin → Modules** | Guarded by `requireFeature("<id>")` and `site_settings` state |
| `RIN_FORCE_PLUGINS` | Force-bundled & locked modules (accepts module IDs or full specs) | Shown as locked; cannot be toggled off | Bypasses runtime toggle check (e.g. `openRin/plugin-demo-mode`) |

---

## Supported Source Spec Formats

Separate multiple entries with newlines, commas, semicolons, or spaces. Lines starting with `#` are ignored as comments:

| Format | Example | Notes |
| :--- | :--- | :--- |
| Default branch shorthand | `openRin/theme-shiue` | Fetches `HEAD` |
| Branch or tag | `openRin/theme-shiue#main`, `owner/repo@v1.2.0` | `#` or `@` selects branch/tag |
| Full GitHub URL | `https://github.com/owner/rin-mod-guestbook@v1.0.0` | Trailing `.git` is stripped automatically |
| Monorepo subpath | `https://github.com/owner/rin-plugins/tree/main/packages/my-plugin` | Targets a branch and subdirectory |
| Commit SHA | `https://github.com/owner/repo/commit/abc1234` | Pins to an exact commit |
| Local directory | `local:./my-plugin`, `file:../rin-plugin-demo` | Relative to Rin workspace root |

---

## Manifest File: `rin-plugin.json`

Every plugin root (or monorepo subpath) must provide `rin-plugin.json`.

### Complete Example

```json
{
  "id": "guestbook",
  "kind": "module",
  "name": "Guestbook",
  "description": "Community visitor guestbook powered by D1",
  "version": "1.0.0",
  "author": "Your Name",
  "entry": "./src/index.ts",
  "adminEntry": "./src/admin.ts",
  "styles": "./src/styles/guestbook.less",
  "defaultEnabled": true
}
```

### Field Reference & Validation Rules

| Field | Required | Type | Default | Rules & Description |
| :--- | :--- | :--- | :--- | :--- |
| `id` | Yes | `string` | — | Must match `^[a-z0-9][a-z0-9-]{1,48}$` (`2-49` lowercase alphanumeric/hyphen chars). Must not collide with built-ins. |
| `kind` | Yes | `"theme" \| "module"` | — | Declares whether the plugin is a storefront theme or a feature module. |
| `name` | Yes | `string` | — | `1-80` chars display name shown in Admin. |
| `entry` | Yes | `string` | — | Safe relative path (no `..`, `\`, or leading `/`). Themes export `RinTheme`; modules export `RinFeatureModulePlugin`. |
| `meta` | No | `string` | — | *(Theme only)* Relative path exporting `ThemeMetadata` separately so API bundles stay small. |
| `adminEntry` | No | `string` | — | *(Module only)* Relative path to Admin SPA extension exporting `RinAdminPlugin`. |
| `styles` | No | `string` | — | Relative path to a `.less` or `.css` file compiled by Vite and loaded when the theme/module is active. |
| `description` | No | `string` | `""` | Short summary (`<= 240` chars). |
| `version` | No | `string` | `"0.1.0"` | Semver string (`<= 32` chars). |
| `author` | No | `string` | `"Community"` | Author name (`<= 80` chars). |
| `defaultEnabled` | No | `boolean` | `true` | *(Module only)* Initial enabled state before an admin toggles it. |

> **Reserved Built-in IDs**: Theme `classic`; Modules `comments`, `search`, `moments`, `friends`, `analytics`, `analytics-insights`, `ai-summary`, `importer`. Community plugins cannot reuse these IDs.

---

## `@openrin/*` SDKs & Runtime Boundaries

Install the published `@openrin/*` packages when developing standalone plugins:

| Package | Exports | Use Case |
| :--- | :--- | :--- |
| `@openrin/theme-sdk` | `defineTheme`, `defineThemeMeta`, Sync Micro-JSX, layout & image primitives | Theme authoring |
| `@openrin/contracts` | `RinFeatureModulePlugin`, D1 types, `Router`, validator `v`, DTOs | Module backend & shared types |
| `@openrin/contracts/lite` | Lightweight types & responsive image resolver (zero server runtime) | Theme SSR / client scripts |
| `@openrin/i18n` | `buildLocalizedPath` and locale helpers | Themes & modules |
| `@openrin/markdown/edge` | `renderMarkdownEdgeFallback`, `sanitizeRenderedHtml` | Sanitizing user Markdown/HTML |
| `@openrin/ui` | `RinButton`, `RinCard`, `RinBadge`, `RinDialog`, `toast`, CSS/Less tokens | Admin extensions & Less styling |

### Runtime Constraints (Cloudflare Workers Free Tier)

- **No Node-only APIs**: Runtime plugin code runs inside `workerd`. Never import `node:fs`, `node:child_process`, `node:path`, or native addons. Use Web Crypto (`crypto.subtle`) for hashing/tokens.
- **No Paid Binding Assumptions**: Only `DB` (D1) and `ASSETS` are guaranteed. Guard any optional binding checks gracefully.
- **HTML Safety**: Any user-supplied or editor HTML/SVG rendered on public pages must pass `sanitizeRenderedHtml()` from `@openrin/markdown/edge`.
- **No Raw `<svg>`**: Use `<Icon icon={...} />` (`@openrin/theme-sdk` + `lucide`) in SSR themes and `lucide-vue-next` (`:size="N"`) in Admin extensions.

---

## Next Steps

- Build a storefront theme: [Theme Development Guide](./theme-development.md)
- Build backend routes, middleware, and cron jobs: [Feature Modules & Server Hooks](./module-development.md)
- Extend the Admin SPA: [Admin UI Extensions (`adminEntry`)](./admin-extensions.md)
- Test locally and publish: [Local Dev, Testing & Publishing](./testing-and-publishing.md)
