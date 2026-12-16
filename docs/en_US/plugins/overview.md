# Plugin Architecture & Manifest (`rin-plugin.json`)

Rin splits plugins by target runtime, bundles them statically during `bun run build`, and lets you enable, disable, or purge them at runtime. When no community plugins are configured, Rin makes no extra network requests and adds no extra bundle weight.

## Built-in and Community Plugins

Rin keeps all 15 built-in plugins (`auth`, `entries`, `media`, `renderer-jsx`, `themes`, `tags`, `comments`, `search`, `moments`, `friends`, `analytics`, `analytics-insights`, `ai-summary`, `importer`, `mcp`) in the top-level `plugins/*` workspace, running them on the exact same lifecycle and storage contract as community plugins. Community plugins have the same access to service injection, isolated KV, D1 migrations, and cleanup as built-in ones.

## What Happens During Build

Each time you run `bun run build` (or `bun run plugins:sync`), the build script processes `RIN_BUILTIN_PLUGINS`, `RIN_PLUGINS`, and `RIN_FORCE_PLUGINS`:

1. Fetches archives from GitHub (using `GITHUB_TOKEN` for private repos) or copies directories referenced with `local:`.
2. Validates each `rin-plugin.json` (`manifestVersion: 2`), checking entrypoints and duplicate IDs.
3. Wires the `server`, `ssr`, `admin`, and style entrypoints into their respective bundles.

## Manifest Format: `rin-plugin.json`

Feature plugin example:

```json
{
  "manifestVersion": 2,
  "id": "guestbook",
  "kind": "plugin",
  "name": "Guestbook",
  "description": "Community visitor guestbook powered by D1 & MCP",
  "version": "1.0.0",
  "server": "./src/server.ts",
  "ssr": "./src/ssr.tsx",
  "admin": "./src/admin.ts",
  "configSchema": "./src/config.ts",
  "migrations": "./migrations",
  "styles": "./src/styles/guestbook.less",
  "defaultEnabled": true,
  "locked": false,
  "i18n": {
    "zh-CN": {
      "name": "留言板",
      "description": "基于 D1 与 MCP 的访客留言板"
    }
  }
}
```

Theme example:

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

| Field | Purpose |
| :--- | :--- |
| `manifestVersion` | Required, always `2` |
| `id`, `kind`, `name` | Unique ID (`a-z0-9-`), `"plugin"` or `"theme"`, and display name |
| `entries.server` | Server entrypoint (`defineServerPlugin`) |
| `entries.ssr` | SSR entrypoint (`defineSsrPlugin` for plugins, or `RinTheme` with `Layout` for themes) |
| `entries.admin` | Admin UI entrypoint (`defineAdminPlugin`) |
| `entries.configSchema` | Schema used to auto-generate the plugin settings dialog in Admin |
| `entries.islands`, `migrations`, `styles`, `meta` | Client islands, D1 SQL migrations directory, stylesheet entrypoint, theme metadata |

## Disabling vs Purging

- Disabling a plugin unregisters its routes, listeners, scheduled tasks, SSR pages, and admin navigation in reverse registration order (and redirects away if you are viewing its admin page), while keeping its database tables and KV data intact so you can re-enable it later.
- Purging a disabled plugin (or orphaned plugin data) from **Admin → Modules** calls `onUninstall` and drops all of its owned tables, KV keys, settings, and migration records.
