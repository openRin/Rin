# Architecture & Manifest

Rin splits plugins by runtime target at build time and bundles them statically. When no community plugins are installed, Rin makes zero extra network requests and adds zero bundle overhead.

- Start with the [OpenRin SDK Overview](/en/sdk/overview) if you are new to `@openrin/*`.
- Code samples: [Plugin Examples](./examples.md) · Guardrails: [Best Practices & Pitfalls](./best-practices.md)

## Plugin Layers

All built-in, official standalone, and community plugins share the exact same `manifestVersion: 2` spec, DI container, and isolated D1 lifecycle:

| Layer | Count | Location | Docs |
| :--- | :---: | :--- | :--- |
| **Platform Core Plugins** | 9 | `openRin/sdk` (`@openrin/plugin-*`), locked core: `admin-console`, `auth`, `renderer-jsx`, `modules` | [Platform Core Plugins](/en/sdk/plugins) |
| **Built-in Blog Plugins** | 14 | `openRin/Rin` (`plugins/*`), locked core: `entries` | [Blog Plugins & Themes](../catalog/index.md) |
| **Official Standalone** | On demand | Standalone repos (e.g. `plugin-mailbox`, `plugin-demo-mode`, `plugin-db-migrator`, `theme-shiue`) | [Ecosystem](/en/ecosystem/plugin-mailbox) |

## 4-Step Development Roadmap

1. **Declare manifest**: Create `rin.plugin.json` (`manifestVersion: 2`) with entrypoints and `serverCapabilities`.
2. **Write entrypoints**: Implement `src/server.ts` ([Feature Modules & Server](./module-development.md)), `src/ssr.tsx`, `src/admin.ts` ([Admin UI Extensions](./admin-extensions.md)), or theme `src/index.ts` ([Theme Development](./theme-development.md)).
3. **Test locally**: Run `RIN_PLUGINS="local:../my-plugin" bun run dev` and unit test with `bun test` ([Testing & Publishing](./testing-and-publishing.md)).
4. **Publish & install**: Push to GitHub, tag a release, and install via `owner/repo@v1.0.0` or the Admin console.

## Directory Layout & API Route Prefix

```text
plugins/<id>/
├── rin.plugin.json        # manifestVersion: 2 manifest & serverCapabilities
├── package.json
└── src/
    ├── server.ts          # Server entrypoint (defineServerPlugin)
    ├── migrations.ts      # D1 SQL migrations (PluginMigration[])
    ├── config.ts          # Optional: auto-rendered PluginConfigSchema
    ├── ssr.tsx            # SSR pages, nav, slots, live fragments & page batch hooks
    ├── admin.ts           # Vue 3 Admin entrypoint (defineAdminPlugin)
    ├── island.ts          # Zero-Vue client island (@openrin/ui/dom)
    └── i18n/              # Plugin-local dictionaries (zh-CN / zh-TW / en / ja)
```

> **Route mount prefix**: Paths declared in `serverCapabilities.routes` and `router.route` / `router.lazy` start with `/v1/...` (e.g. `/v1/entries`). `@openrin/web-host` mounts them under `/api`, so clients call `/api/v1/...`.

## Build Split & Runtime Lifecycle

`bun run build` (`openrin sync`) validates `rin.plugin.json`, generates `.rin/generated/*`, splits each entrypoint target, and emits an AOT dispatch table from `serverCapabilities`:

```mermaid
stateDiagram-v2
  [*] --> Registered: "Static build registration"
  Registered --> Active: "Enabled & AOT hit (route/event/Queue/Cron)"
  Active --> Disabled: "Disabled in Admin -> LIFO onDispose / onDeactivate"
  Disabled --> Active: "Re-enabled (tables & KV preserved)"
  Disabled --> Purged: "Purge in Admin -> onUninstall + drop tables/KV/config/migrations"
  Purged --> [*]
```

- **DI**: Declare required services at top-level `inject: { required: [...] }`; declare optional collaborations in `optional` or inner `ctx.inject([...], cb)`.
- **Purge**: Runs `onUninstall({ db, kv })`, then drops `ownedTables`, KV rows, config, and migration records.

## Manifest File: `rin.plugin.json` (Manifest v2 SSOT)

### Feature Plugin Example (`kind: "plugin"`)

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
  "migrations": "./src/migrations.ts",
  "islands": { "GuestbookForm": "./src/island.ts" },
  "styles": "./src/styles/guestbook.less",
  "defaultEnabled": true,
  "locked": false,
  "serverCapabilities": {
    "routes": ["/v1/guestbook"],
    "publicReadRoutes": ["/v1/guestbook"],
    "events": ["admin:settings-sections"],
    "services": ["mcp", "resources"],
    "providesServices": [],
    "requiresServices": [],
    "bindings": []
  },
  "i18n": {
    "zh-CN": { "name": "留言板", "description": "基于 D1 与 MCP 的访客留言板" }
  }
}
```

### Theme Example (`kind: "theme"`)

```json
{
  "manifestVersion": 2,
  "id": "shiue",
  "kind": "theme",
  "name": "Shiue",
  "version": "1.0.0",
  "entry": "./src/index.ts",
  "meta": "./src/meta.ts",
  "styles": "./src/styles/theme.less"
}
```

### Field Reference

| Field | Description |
| :--- | :--- |
| `manifestVersion` | Required, must be `2` |
| `id` / `kind` / `name` | Unique ID (`^[a-z0-9][a-z0-9-]{1,48}$`), kind (`"plugin"` or `"theme"`), and display name |
| `server` / `ssr` / `admin` | Server, SSR, and Admin entrypoints (`kind: "plugin"`) |
| `configSchema` / `migrations` / `islands` / `styles` | Auto-generated settings form, D1 migrations, zero-Vue islands, and `.less` styles |
| `entry` / `meta` | Theme entrypoint (exports `RinTheme` with `Layout`) and lightweight metadata (`kind: "theme"`) |
| `serverCapabilities.routes` / `publicReadRoutes` | AOT route prefixes and anonymous public read prefixes |
| `serverCapabilities.events` / `services` | Subscribed events and consumed host services (`queue`, `cron`, `email`, `mcp`, `resources`) |
| `serverCapabilities.providesServices` | Kernel service names provided by this plugin (used to resolve activation order) |
| `serverCapabilities.requiresServices` | Prerequisite services (e.g. `["turnstile"]`); host activates providers on demand first |
| `serverCapabilities.bindings` | Optional Cloudflare bindings (e.g. `["r2", "images", "ai", "rateLimiter", "analyticsEngine"]`) surfaced in Admin health checks |
