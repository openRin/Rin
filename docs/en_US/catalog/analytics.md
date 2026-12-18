# Analytics

`analytics` (`@openrin/plugin-analytics`) is Rin's built-in privacy-first traffic counter plugin. It tracks per-entry page views (PV) and estimates unique visitors (UV) using a 1024-register HyperLogLog (HLL) without cookies or third-party trackers. When `analytics-insights` is also enabled, both plugins coalesce their D1 writes into a single `db.batch()` round-trip.

## Architecture & Directory Layout

Source lives in `plugins/analytics/` with four entry points (`server`, `ssr`, `admin`, `migrations`):

```text
plugins/analytics/
├── rin-plugin.json
├── package.json
└── src/
    ├── server.ts                         # Server entry: mounts routes, provides service, registers MCP tool
    ├── ssr.tsx                           # SSR entry: extends entry D1 batch and entry:meta slot
    ├── admin.ts                          # Admin entry: registers dashboard overview widget
    ├── migrations.ts                     # D1 migration (entry_stats)
    ├── server/
    │   ├── routes-public.ts              # Public endpoints: GET /stats/:entryId, POST /visit
    │   ├── routes.ts                     # Admin endpoint: GET /overview (with batch extension hook)
    │   ├── hll.ts                        # 10-bit (1024-register) HyperLogLog implementation
    │   └── mcp-tools.ts                  # MCP tool: get_analytics_overview
    └── admin/
        └── AnalyticsOverviewWidget.vue   # Dashboard KPI cards & Top 10 entries list
```

### Runtime Collaboration

- **Service injection**: `server.ts` declares `inject: { required: ["router"], optional: ["mcp"] }` and provides the `analytics` service. At request time, `routes-public.ts` looks up the optional `analytics-insights-sink` service (provided by `analytics-insights`). When enabled, `POST /api/v1/analytics/visit` updates `entry_stats` and `analytics_buckets` in a single D1 batch.
- **Dashboard aggregation event**: `GET /api/v1/admin/analytics/overview` emits the serial event `analytics:overview-batch`, letting plugins such as `comments` and `friends` append pending-count queries to the same D1 batch and populate `pendingComments` / `pendingFriends`.
- **Privacy-preserving UV**: Each visit hashes `${ip}|${userAgent}|${YYYY-MM-DD}` with SHA-256 and extracts 64 bits (10-bit bucket index + 54-bit leading-zero count) to update HLL registers. Raw IPs and user agents are never stored in `entry_stats`.

## Manifest & Capabilities

Key fields in `rin-plugin.json`:

| Field | Value |
| --- | --- |
| `manifestVersion` | `2` |
| `id` | `analytics` |
| `kind` | `plugin` |
| `defaultEnabled` | `true` |
| `ownedTables` | `["entry_stats"]` |
| `server` | `./src/server.ts` |
| `ssr` | `./src/ssr.tsx` |
| `admin` | `./src/admin.ts` |
| `migrations` | `./src/migrations.ts` |
| `serverCapabilities.routes` | `["/v1/analytics", "/v1/admin/analytics"]` |
| `serverCapabilities.services` | `["mcp"]` |

## HTTP API, MCP & Beacon Contract

### HTTP Routes

| Method & Path | Auth / Rate Limit | Description |
| --- | --- | --- |
| `GET /api/v1/analytics/stats/:entryId` | Public, `Cache-Control: no-store` | Returns `{ entryId, pv, uv }` for a published entry. |
| `POST /api/v1/analytics/visit` | Public, rate limit `analytics:visit` (120 req / 60s) | Records a visit. With `{ entryId, path? }`, atomically increments `entry_stats` and returns `{ entryId, pv, uv }`. With `{ path }` only, delegates to `analytics-insights-sink` and returns `{ ok: true }`. |
| `GET /api/v1/admin/analytics/overview` | `site:manage` | Returns total PV, total/published entry counts, pending comment/friend counts, and top 10 entries sorted by PV descending. |

> `POST /api/v1/analytics/visit` enforces module state via `site_settings` (`modules.states`) and `RIN_FORCE_PLUGINS`, returning `403 MODULE_DISABLED` when disabled. Responses set `X-Rin-Cache-Scope: none` and `Cache-Control: no-store`.

### MCP Tools

| Tool Name | Permission | Mutating | Description |
| --- | --- | --- | --- |
| `get_analytics_overview` | `site:manage` | `false` | Proxies `/v1/admin/analytics/overview` so AI clients can inspect site-wide PV/UV metrics. |

### SSR & Generic Client Beacon Contract

`src/ssr.tsx` hooks into two SSR extension points:

1. `ssr.extendPageBatch("entry", ...)` appends `SELECT entry_id, pv, hll_data FROM entry_stats` to the entry page's single D1 batch and populates `state.stats`.
2. `ssr.addSlot("entry:meta", ...)` renders an element with `needsEnhancer: true` using the generic element beacon contract handled by `@openrin/web-host` (`client/enhancer.js`):

```html
<span
  data-rin-beacon-url="/api/v1/analytics/visit"
  data-rin-beacon-payload='{"entryId":42}'
  data-rin-beacon-template="· __PV__ views · __UV__ visitors"
>
  · 128 views · 94 visitors
</span>
```

**Generic Beacon Contract (`web-host/client/enhancer.js`)**:

- Once the tab is visible (`runWhenVisible`), the enhancer queries all `[data-rin-beacon-url]` elements.
- It merges `{ path: window.location.pathname }` with the JSON in `data-rin-beacon-payload` and sends a `POST` request with `keepalive: true`.
- If the JSON response contains scalar fields and `data-rin-beacon-template` is set, tokens formatted as `__<KEY>__` (such as `__PV__` and `__UV__`) are replaced in-place on `el.textContent`.
- Only when **zero** `[data-rin-beacon-url]` elements exist on the page does the enhancer fall back to `<meta name="rin-beacon-url">` (used by `analytics-insights` for non-entry pages), preventing duplicate visit beacons.

## Database Tables & Migrations

Migration file: `src/migrations.ts` (`0001_init_analytics.sql`).

### `entry_stats`

| Column | Type & Constraints | Description |
| --- | --- | --- |
| `entry_id` | `INTEGER PRIMARY KEY NOT NULL REFERENCES entries(id) ON DELETE CASCADE` | Foreign key to `entries(id)` with cascade delete. |
| `pv` | `INTEGER DEFAULT 0 NOT NULL` | Cumulative page views (`pv = entry_stats.pv + 1` on conflict). |
| `hll_data` | `TEXT DEFAULT '' NOT NULL` | Base64-encoded 1024-byte HyperLogLog register array ($p = 10, m = 1024$, with linear counting for small cardinalities). |
| `updated_at` | `TEXT NOT NULL` | ISO-8601 UTC timestamp of last update. |

## Configuration & Extension Examples

### Enabling & Locking

Enabled by default (`defaultEnabled: true`). Administrators can toggle it in **Modules**, or force-enable it via `RIN_FORCE_PLUGINS="analytics"`.

### Appending Dashboard Metrics

Other plugins can contribute extra counters to `GET /api/v1/admin/analytics/overview` by subscribing to `analytics:overview-batch`:

```ts
ctx.on("analytics:overview-batch", ({ db, statements, applyResults }) => {
  statements.push(
    db.prepare("SELECT COUNT(*) AS cnt FROM comments WHERE status = 'pending'"),
  );
  applyResults.push((results, offset) => {
    const row = results[offset]?.results?.[0] as { cnt?: number } | undefined;
    return { pendingComments: Number(row?.cnt ?? 0), consumed: 1 };
  });
});
```

### Reusing the Beacon Contract

Any theme that renders the `entry:meta` slot automatically gets live PV/UV hydration. Custom plugins can emit `data-rin-beacon-url`, `data-rin-beacon-payload`, and `data-rin-beacon-template` on any SSR element to trigger post-visibility beacons without shipping custom client JS.
