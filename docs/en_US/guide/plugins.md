# Community Plugins & Themes (`RIN_PLUGINS`)

Rin supports build-time community **themes** and **feature modules**. You can manage plugin repositories directly in **Admin → Modules** via the built-in **GitHub App Plugin Manager**, or configure the `RIN_PLUGINS` environment variable / GitHub Actions Repository Variable manually. During `bun run build`, Rin fetches and bundles them directly into your Worker and static assets.

> When `RIN_PLUGINS` is empty, Rin emits empty generated stubs with zero network calls and zero runtime bundle overhead.

---

## Installing Plugins

### Option A: One-Click via Admin (GitHub App)

1. Open **Admin → Modules** and use **Create GitHub App** (one-click manifest flow) and **Install on Repository** to grant access to your Rin repository.
2. Add plugin repositories in **Plugin Repositories** (for example, `openRin/theme-shiue#main`).
3. Click **Deploy Now** to sync `RIN_PLUGINS` and trigger your GitHub Actions deployment workflow.

### Option B: `RIN_PLUGINS` Variable

Separate multiple entries with newlines, commas, semicolons, or spaces. Lines starting with `#` are treated as comments.

```env
RIN_PLUGINS="
  # Official community theme (Shiue Masonry)
  openRin/theme-shiue#main
  # Pin to a tag, commit, or monorepo subpath
  https://github.com/owner/rin-mod-guestbook@v1.0.0
  https://github.com/owner/rin-plugins/tree/main/packages/my-plugin
  https://github.com/owner/rin-pinned/commit/abc1234
"
```

For local plugin development, reference a workspace-relative directory:

```bash
RIN_PLUGINS="local:./my-plugin" bun run build
```

For private GitHub repositories, provide `GITHUB_TOKEN` during the build.

---

## Plugin Developer Documentation Series

To build a custom storefront theme or feature module from scratch, follow the dedicated **Plugin Development** series:

- [Plugin Architecture & Manifest (`rin-plugin.json`)](../plugins/overview.md) — Build-time sync pipeline, `RIN_PLUGINS` vs `RIN_FORCE_PLUGINS`, manifest validation, and `@openrin/*` SDKs
- [Theme Development Guide](../plugins/theme-development.md) — Sync Micro-JSX, `ThemeSettingsSchema`, the 9 required pages, slots, responsive images, and Less styling
- [Feature Modules & Server Hooks](../plugins/module-development.md) — `createApiRoutes`, `Router` & validator `v`, D1 access, `apiMiddleware`, and `onScheduled` cron jobs
- [Admin UI Extensions (`adminEntry`)](../plugins/admin-extensions.md) — Root overlays, custom Admin routes, and `@openrin/ui` components
- [Local Dev, Testing & Publishing](../plugins/testing-and-publishing.md) — `local:` dev loop, unit tests, R2 mirror checklist, and GitHub releases

> Below is a minimal quick-reference snippet; see the series above for full details.

### Standalone Development (`@openrin/*` npm SDKs)

Develop themes or feature modules in an independent repository using the published `@openrin/*` SDK packages (see [`openRin/theme-shiue`](https://github.com/openRin/theme-shiue) for a complete real-world example):

```bash
bun add -D @openrin/theme-sdk @openrin/contracts @openrin/i18n
```

For themes using Sync Micro-JSX (`.tsx`), set `jsxImportSource` in `tsconfig.json`:

```json
{
  "compilerOptions": {
    "jsx": "react-jsx",
    "jsxImportSource": "@openrin/theme-sdk"
  }
}
```

Every plugin (or monorepo subpath) must contain a `rin-plugin.json` manifest at its root:

```json
{
  "id": "my-plugin",
  "kind": "module",
  "name": "My Plugin",
  "description": "Short description shown in Admin",
  "version": "0.1.0",
  "author": "Your Name",
  "entry": "./src/index.ts",
  "meta": "./src/meta.ts",
  "styles": "./src/styles.less",
  "defaultEnabled": true
}
```

### Manifest Fields

| Field | Required | Description |
| :--- | :--- | :--- |
| `id` | Yes | Unique kebab-case identifier (`2-49` chars, `[a-z0-9-]`), cannot collide with built-ins (`classic`, `comments`, `search`, `moments`, `friends`, `analytics`, `analytics-insights`, `ai-summary`, `importer`). |
| `kind` | Yes | `"theme"` or `"module"`. |
| `name` | Yes | Display name (`1-80` chars). |
| `entry` | Yes | Relative path to the TypeScript/JavaScript entry module. |
| `meta` | No | *(Theme only)* Relative path exporting `themeMeta` (`ThemeMetadata`), if separated from `entry` for lighter API bundles. |
| `styles` | No | Relative path to a `.less` or `.css` stylesheet bundled by Vite. |
| `description` | No | Short summary (`<= 240` chars). |
| `version` | No | Semantic version string (default `"0.1.0"`). |
| `author` | No | Author name (default `"Community"`). |
| `defaultEnabled` | No | *(Module only)* Initial enabled state before Admin toggles it (default `true`). |

---

### Minimal Community Theme (`kind: "theme"`)

Export a `RinTheme` as `default` from `entry` (and optionally `themeMeta` from `meta`):

```ts
// src/meta.ts
import type { ThemeMetadata } from "@openrin/contracts/lite";

export const themeMeta: ThemeMetadata = {
  id: "zen-nord",
  name: "Zen Nord",
  version: "1.0.0",
  description: "Minimalist community theme",
  author: "Community",
  settingsSchema: [],
};

export default themeMeta;
```

```ts
// src/index.ts
import { defineTheme } from "@openrin/theme-sdk";
import { themeMeta } from "./meta.ts";

export default defineTheme({
  ...themeMeta,
  pages: {
    // Implement Home, Entry, Archive, Tags, TagDetail, Moments, Friends, Search, NotFound
  },
});
```

---

### Minimal Feature Module (`kind: "module"`)

Export a `RinFeatureModulePlugin` as `default` from `entry`:

```ts
// src/index.ts
import type { RinFeatureModulePlugin } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";

const plugin: RinFeatureModulePlugin = {
  id: "guestbook",
  name: "Guestbook",
  description: "Community visitor guestbook",
  defaultEnabled: true,
  navItem: { label: "Guestbook", path: "/guestbook" },
  headHtml: ({ siteName }) => `<meta name="x-rin-site" content="${siteName}">`,
  createApiRoutes() {
    const app = new Router();
    app.get("/ping", (c) => c.json({ ok: true }));
    return app;
  },
};

export default plugin;
```

- API routes returned by `createApiRoutes()` are automatically mounted under `/api/v1/plugins/<id>` and guarded by `requireFeature("<id>")`.
- The module appears in **Admin → Modules** with a `Community` badge and can be enabled/disabled at runtime.
- Because plugins bundle into Cloudflare Workers (`workerd`), avoid Node-only APIs (`node:fs`, `node:child_process`) in runtime code.
