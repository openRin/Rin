# Plugin Architecture & Manifest (`rin-plugin.json`)

Rin pairs **build-time split-entry bundling** with a **runtime micro-kernel (`@openrin/plugin-kernel` + `@openrin/edge-core`)**: plugins stay neatly split per runtime, bundle straight into the Worker, and can be toggled, hot-disposed, or purged cleanly at any time.

> [!NOTE]
> When no community plugins are configured, Rin makes zero network calls and adds zero bundle overhead.

---

## 100% Equal — Zero Built-in Privilege

The kernel owns only 7 generic infrastructure tables: `site_settings`, `d1_migrations`, `plugin_kv`, `plugin_tables`, `static_pages`, `static_tag_index`, and `static_revalidation_queue`.

Foundation plugins (`auth`, `entries`, `media`, `renderer-jsx`), all 10 feature plugins (`tags`, `comments`, `search`, `moments`, `friends`, `analytics`, `analytics-insights`, `ai-summary`, `importer`, `mcp`), and community plugins all share the exact same lifecycle and Purge contract.

---

## What the Build Sync Does

During `bun run build` (or `bun run plugins:sync`), `scripts/lib/plugins.ts` processes `RIN_PLUGINS` and `RIN_FORCE_PLUGINS`:

1. **Fetch**: Downloads GitHub tarballs into `.rin-plugins/` (supports `GITHUB_TOKEN`) or copies `local:` directories.
2. **Validate**: Checks `rin-plugin.json` (`manifestVersion: 2`) via `RinPluginManifestSchema`, verifying every declared file and rejecting ID collisions.
3. **Emit Split Registries**:
   - `apps/web/src/generated/server-plugins.ts` (Worker server entries + D1 migrations)
   - `apps/web/src/generated/ssr-plugins.ts` (SSR pages, slots, and community themes)
   - `apps/web/src/generated/islands.ts` & `plugin-assets.json` (Client islands & styles)
   - `apps/admin/src/generated/plugins.ts` (Admin SPA extensions)

---

## Manifest File: `rin-plugin.json`

### Feature Plugin Example

```json
{
  "manifestVersion": 2,
  "id": "guestbook",
  "kind": "plugin",
  "name": "Guestbook",
  "description": "Community visitor guestbook powered by D1 & MCP",
  "version": "1.0.0",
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

### Theme Plugin Example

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

| Field | Description |
| :--- | :--- |
| `manifestVersion` | Required; must be `2` |
| `id` / `kind` / `name` | Unique ID (`a-z0-9-`), kind (`"plugin"` or `"theme"`), and display name |
| `entries.server` | Server Worker entry (`defineServerPlugin`) |
| `entries.ssr` | SSR entry (`defineSsrPlugin` for plugins; `RinTheme` with `Layout` for themes) |
| `entries.admin` | Admin SPA entry (`defineAdminPlugin`) |
| `entries.configSchema` | Schema for auto-generated Admin config dialogs |
| `entries.islands` / `migrations` / `styles` / `meta` | Client islands, D1 SQL migrations dir, styles, and standalone theme metadata |

---

## Disable vs Purge

- **Disable**: Disposes routes, listeners, cron jobs, SSR pages, and Admin nav/routes in reverse LIFO order (redirecting active disabled Admin routes to `/`), while **preserving D1 tables and `plugin_kv`** for re-enabling later.
- **Purge**: In **Admin → Modules**, purging any disabled or orphaned plugin calls `onUninstall` and drops its owned tables, `plugin_kv` rows, stored config, and `d1_migrations` records.
