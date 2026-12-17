# Architecture & Manifest

Rin splits plugins by target runtime, bundles them statically during `bun run build`, and lets you enable, disable, or purge them at runtime. When no community plugins are configured, Rin makes no extra network requests and adds no extra bundle weight.

- Hands-on code: [Plugin Development Examples](./examples.md)
- Engineering standards: [Plugin Best Practices & Pitfalls](./best-practices.md)

## Built-in and Community Plugins

Rin keeps all 20 default built-in plugins (`admin-console`, `auth`, `turnstile`, `oauth-github`, `entries`, `media`, `renderer-jsx`, `themes`, `tags`, `comments`, `search`, `moments`, `friends`, `analytics`, `analytics-insights`, `ai-summary`, `importer`, `notifications`, `modules`, `mcp`; with `admin-console`, `auth`, `entries`, `renderer-jsx`, and `modules` locked) plus opt-in official plugins (such as `db-migrator` enabled via `RIN_PLUGINS="builtin:db-migrator"`, or `monitors`, `incidents`, `status-page`, and `theme-status` used in `RIN_PROFILE=status`) in the top-level `plugins/*` workspace, running them on the exact same lifecycle and storage contract as community plugins. Community plugins have the same access to service injection, isolated KV, D1 migrations, and cleanup as built-in ones.

## Build-Time Sync & Multi-Target Bundle Splitting

Each time you run `bun run build` (or `bun run plugins:sync`), `scripts/fetch-plugins.ts` processes `RIN_BUILTIN_PLUGINS`, `RIN_PLUGINS`, and `RIN_FORCE_PLUGINS`:

1. Fetches archives from GitHub (using `GITHUB_TOKEN` for private repos) or copies directories referenced with `local:` / `builtin:`.
2. Validates each `rin-plugin.json` (`manifestVersion: 2`) against `RinPluginManifestSchema`, checking entrypoints and duplicate IDs.
3. Generates `apps/web/src/generated/*` and `apps/admin/src/generated/*`, wiring `server`, `ssr`, `admin`, `islands`, `styles`, and `migrations` into their respective bundles, and emits an AOT (Ahead-of-Time) route bitmask and event subscriber table from `serverCapabilities`.

```mermaid
flowchart LR
  ENV["Env: RIN_BUILTIN_PLUGINS / RIN_PLUGINS / RIN_FORCE_PLUGINS"] --> SYNC["scripts/fetch-plugins.ts"]
  SYNC --> MANIFEST["Validate rin-plugin.json (manifestVersion: 2)"]
  MANIFEST --> SERVER["server entry + migrations + AOT dispatch"]
  MANIFEST --> SSR["ssr entry (apps/web)"]
  MANIFEST --> ADMIN["admin entry + configSchema (apps/admin)"]
  MANIFEST --> ISLANDS["islands zero-Vue client scripts"]
  MANIFEST --> STYLES["styles (.less stylesheet entry)"]
```

## Runtime Lifecycle State Machine

On Cloudflare Workers, `ServerPluginHost` manages plugins via `@openrin/plugin-kernel`'s `PluginReconciler` and AOT dispatch:

- **Registered**: Compiled into the Worker bundle, but not loaded on cold start when `serverCapabilities` is declared.
- **Enabled / AOT Activated**: Lazily `load()`ed and mounted (`apply(ctx, config)`) when a request matches its declared routes, events, Cron, or Queue tasks.
- **Disabled**: Unregisters routes, listeners, scheduled tasks, SSR pages, and admin navigation in reverse registration order (LIFO) via `ctx.onDispose(...)` and `onDeactivate` (and redirects away if viewing its admin page), while keeping database tables and KV data intact so you can re-enable it later.
- **Purged**: Purging a disabled plugin (or orphaned plugin data) from **Admin → Modules** triggers `onUninstall({ db, kv })`, then drops its `ownedTables`, KV keys, plugin config, and migration records.

```mermaid
stateDiagram-v2
  [*] --> Registered: "Bundled at build time"
  Registered --> Active: "Enabled and matched by AOT route/event/Queue/Cron"
  Active --> Disabled: "Disabled in Admin -> LIFO onDispose / onDeactivate"
  Disabled --> Active: "Re-enabled (tables and KV preserved)"
  Disabled --> Purged: "Purged in Admin -> onUninstall + drop tables/KV/config"
  Purged --> [*]
```

## Dependency Injection (DI) & Capability Graph

`@openrin/plugin-kernel` provides a sync/async hybrid DI container tailored for edge isolates. Plugins declare required dependencies in top-level `inject` and optional dependencies inside `apply` via `ctx.inject([...], cb)`:

```mermaid
flowchart LR
  KERNEL["@openrin/plugin-kernel (DI & Event Bus)"]
  KERNEL --> SERVER_SVC["Core Server: router / db / settings / cache / auth"]
  KERNEL --> ASYNC_SVC["Async & Platform: queue / cron / email / ai / storage / notifier"]
  KERNEL --> EDGE_SVC["Edge Core: resources (@openrin/edge-core/resources) / live (@openrin/edge-core/live)"]
  KERNEL --> SSR_SVC["SSR: ssr / ssrMedia (@openrin/plugin-kernel/ssr)"]
  KERNEL --> ADMIN_SVC["Admin: admin (@openrin/plugin-kernel/admin)"]
  KERNEL -. "Optional ctx.inject(['mcp'])" .-> MCP["mcp (McpService)"]
```

## Manifest Format: `rin-plugin.json`

Feature plugin example (`kind: "plugin"`):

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
  "migrations": "./migrations.ts",
  "islands": {
    "GuestbookForm": "./src/island.ts"
  },
  "styles": "./src/styles/guestbook.less",
  "defaultEnabled": true,
  "locked": false,
  "serverCapabilities": {
    "routes": ["/v1/guestbook", "/v1/admin/guestbook"],
    "publicReadRoutes": ["/v1/guestbook"],
    "events": ["admin:settings-sections"],
    "services": ["mcp", "resources"]
  },
  "i18n": {
    "zh-CN": {
      "name": "留言板",
      "description": "基于 D1 与 MCP 的访客留言板"
    }
  }
}
```

Theme example (`kind: "theme"`):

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

| Field | Purpose |
| :--- | :--- |
| `manifestVersion` | Required, always `2` |
| `id`, `kind`, `name` | Unique ID (`^[a-z0-9][a-z0-9-]{1,48}$`), `"plugin"` or `"theme"`, and display name |
| `server` | Server entrypoint (`defineServerPlugin`) |
| `ssr` | SSR entrypoint (`defineSsrPlugin`) |
| `admin` | Admin UI entrypoint (`defineAdminPlugin`) |
| `configSchema` | Schema used to auto-generate the plugin settings dialog in Admin (`PluginConfigSchema`) |
| `islands`, `migrations`, `styles` | Client island map, D1 SQL migrations module, `.less` stylesheet entrypoint |
| `serverCapabilities` | AOT capability declaration (`routes`, `publicReadRoutes`, `events`, `services`) for lazy activation and public read caching |
| `entry`, `meta` | Theme entrypoint (exports `RinTheme` with `Layout`) and theme metadata (for `kind: "theme"`) |

## Further Reading

- [Feature Plugin Development Guide](./module-development.md)
- [Admin Extensions Guide](./admin-extensions.md)
- [Theme Development Guide](./theme-development.md)
- [Plugin Development Examples](./examples.md)
- [Plugin Best Practices & Pitfalls](./best-practices.md)
