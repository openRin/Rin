# Plugin Architecture & Manifest (`rin-plugin.json` v3)

Rin v3 combines **build-time split-entry bundling**, the **Cordis-style micro-kernel (`@openrin/plugin-kernel`)**, and the **empty-shell Cloudflare edge base (`@openrin/edge-core`)**:

- **Build-Time Split Bundling**: During `bun run build`, the plugin sync pipeline fetches, validates, and compiles community plugins into strict per-runtime entrypoints (`server`, `ssr`, `admin`, `islands`, `styles`) so Cloudflare Workers execute zero dynamic code with ultra-fast cold starts.
- **Micro-Kernel & Edge Base (`@openrin/plugin-kernel` + `@openrin/edge-core`)**: Provides `Kernel`, `Fiber`, `Context`, `Service`, `inject`, `EventBus`, and deterministic **LIFO Dispose**, backed by `@openrin/edge-core` drivers for D1, R2 Blob, Tasks/Queue, Assets, Tag-Based Static Engine, dual-mode `<cf-live>`, and declarative `ResourceRuntime`.
- **100% Equal Treatment — Zero Built-in Privilege**: Kernel infrastructure tables are strictly limited to 7 generic tables (`site_settings`, `d1_migrations`, `plugin_kv`, `plugin_tables`, `static_pages`, `static_tag_index`, `static_revalidation_queue`). Foundation plugins (`auth`, `entries`, `media`, `renderer-jsx`), all **10 feature plugins** (`tags`, `comments`, `search`, `moments`, `friends`, `analytics`, `analytics-insights`, `ai-summary`, `importer`, `mcp`), and community plugins share the exact same kernel and Disable/Purge lifecycle.

> When `RIN_PLUGINS` and `RIN_FORCE_PLUGINS` are empty, Rin emits deterministic empty stubs with zero network requests and zero runtime overhead.

---

## Build-Time Sync Pipeline

Whenever `bun run build` (or `bun run plugins:sync`) runs, `scripts/lib/plugins.ts` performs:

1. **Resolve Specs**: Merges `RIN_PLUGINS` and `RIN_FORCE_PLUGINS`.
2. **Fetch & Extract**: Downloads GitHub tarballs into `.rin-plugins/plugin-<i>` (with path-traversal protection; supports `GITHUB_TOKEN`) or copies `local:` / `file:` directories.
3. **Validate Manifest**: Validates `rin-plugin.json` (`manifestVersion: 2`) via `RinPluginManifestSchema`, verifies every declared entrypoint file, and rejects ID collisions.
4. **Emit Split Registries**:
   - `apps/web/src/generated/server-plugins.ts`: Server plugin entries, D1 migrations, and forced plugin IDs.
   - `apps/web/src/generated/ssr-plugins.ts`: SSR plugin entries and community theme registry.
   - `apps/web/src/generated/islands.ts`: Client hydration islands registry.
   - `apps/web/src/generated/plugin-assets.json`: Theme/plugin CSS asset paths.
   - `apps/admin/src/generated/plugins.ts`: Admin SPA `COMMUNITY_ADMIN_PLUGINS`.

---

## Manifest File: `rin-plugin.json` (v2)

### Feature Plugin (`kind: "plugin"`)

```json
{
  "manifestVersion": 2,
  "id": "guestbook",
  "kind": "plugin",
  "name": "Guestbook",
  "description": "Community visitor guestbook powered by D1 & MCP",
  "version": "1.0.0",
  "author": "Your Name",
  "entries": {
    "server": "./src/server.ts",
    "ssr": "./src/ssr.tsx",
    "admin": "./src/admin.ts",
    "configSchema": "./src/config.ts",
    "migrations": "./migrations",
    "styles": "./src/styles/guestbook.less"
  },
  "defaultEnabled": true
}
```

### Theme Plugin (`kind: "theme"`)

```json
{
  "manifestVersion": 2,
  "id": "shiue",
  "kind": "theme",
  "name": "Shiue",
  "version": "1.0.0",
  "entries": {
    "ssr": "./src/index.ts",
    "meta": "./src/meta.ts",
    "styles": "./src/styles/theme.less"
  }
}
```

### Manifest Fields

| Field | Required | Description |
| :--- | :--- | :--- |
| `manifestVersion` | Yes | Must be `2`. |
| `id` | Yes | Matches `^[a-z0-9][a-z0-9-]{1,48}$`; must not collide with built-in IDs. |
| `kind` | Yes | `"plugin"` or `"theme"`. |
| `name` | Yes | `1-80` character display name. |
| `entries.server` | No | Server Worker entrypoint (default export `defineServerPlugin(...)`). |
| `entries.ssr` | No | SSR entrypoint (plugins export `defineSsrPlugin(...)`; themes export `RinTheme` with required `Layout`). |
| `entries.admin` | No | Admin SPA entrypoint (default export `defineAdminPlugin(...)`). |
| `entries.configSchema` | No | Standalone `PluginConfigSchema` for auto-generated Admin settings forms. |
| `entries.islands` | No | Client interactive Island entry map. |
| `entries.migrations` | No | Plugin-owned D1 SQL migrations directory. |
| `entries.styles` | No | `.less` or `.css` entrypoint. |
| `entries.meta` | No | *(Theme only)* Standalone `ThemeMetadata` entrypoint. |
| `defaultEnabled` | No | Default enabled state (`true` by default). |

---

## 4-Layer Cleanup & Equal Purge

1. **Runtime LIFO Dispose**: Disabling a plugin or losing a required service automatically disposes routes, event listeners, scheduled jobs, markdown hooks, SSR pages/slots, and Admin nav/routes (auto-redirecting active disabled Admin routes to `/`), cascading to dependents.
2. **Edge Cache & Queue Convergence**: State/config updates bump `cacheEpoch`, invalidate edge PoP caches, clean R2 mirrors, and `ack()` stale queue tasks for disabled plugins.
3. **Disable vs Purge**: Disabling preserves D1 tables and `plugin_kv`. Explicit **Purge Data** (available in **Admin → Modules** for any disabled or orphaned plugin) runs `onUninstall`, drops owned non-Core-Host tables, and deletes `plugin_kv`, `plugins.configs[id]`, and `d1_migrations` records.
4. **Runtime Observability**: `GET /api/v1/admin/plugins/runtime` reports each plugin's Fiber state (`active`, `pending`, `disabled`, `failed`), provided/required/optional services, owned tables, and orphaned plugin data.
