# Analytics Insights

`analytics-insights` (`@openrin/plugin-analytics-insights`) is Rin's official time-series traffic and comment analytics plugin. It stores rolled-up counters in a single `analytics_buckets` table across four dimensions (total, page path, geographic region, and IP), powers interactive stacked HTML5 Canvas 2D dashboards in the Admin SPA, and runs tiered auto-compaction with cardinality folding to keep D1 storage bounded.

## Architecture & Directory Layout

Source lives in `plugins/analytics-insights/`:

```text
plugins/analytics-insights/
├── rin.plugin.json
├── package.json
└── src/
    ├── server.ts                         # Server entry: visit sink service, admin routes, cron compaction, comment listener
    ├── ssr.tsx                           # SSR entry: injects head:extra meta beacon for non-entry pages
    ├── admin.ts                          # Admin entry: registers /insights route and sidebar nav item
    ├── migrations.ts                     # D1 migration (analytics_buckets)
    ├── core/
    │   ├── constants.ts                  # Tiers, dimensions, metrics, retention & cardinality caps
    │   ├── collector.ts                  # IP/region/path normalization, D1 upsert statement, Analytics Engine dual-write
    │   ├── compactor.ts                  # 5m -> 1h -> 1d rollup, tail folding & overflow pruning
    │   ├── compactor-stats.ts            # Row/byte estimation & compaction state persistence
    │   └── index.ts                      # Core barrel export
    ├── server/
    │   ├── routes.ts                     # /v1/plugins/analytics-insights/* admin endpoints
    │   └── query.ts                      # Adaptive bucket sizing, Top-24 series aggregation & title lookup
    └── admin/
        ├── AnalyticsInsightsPage.vue     # Main insights view
        ├── AnalyticsInsightsPanel.vue    # Controls, charts & storage summary
        ├── DashboardChartCard.vue        # Canvas 2D stacked bar chart card & floating tooltip
        ├── DashboardChartLegend.vue      # Interactive legend component
        ├── TimeRangeControl.vue          # Preset and custom time range selector
        ├── DualCalendarPicker.vue        # Dual-month date range picker
        ├── use-canvas-chart.ts           # HiDPI Canvas lifecycle, pointer hit-testing & theme sync
        ├── chart-scale.ts                # Palettes, linear/log nice ticks & tooltip builder
        ├── chart-layout.ts               # Stacked/grouped bar geometry, axis thinning & hit-testing
        ├── chart-draw.ts                 # Canvas 2D renderer
        ├── chart-legend.ts               # Legend formatting helpers
        ├── api.ts                        # Admin API client
        └── model.ts                      # View models & types
```

### Data Pipeline

1. **Ingestion**:
   - **Entry pages**: `analytics` calls the `analytics-insights-sink` service exposed by this plugin so `POST /api/v1/analytics/visit` upserts both `entry_stats` and 4 `tier = 0` (5-minute) rows in `analytics_buckets` inside one D1 `batch`.
   - **Non-entry pages**: `src/ssr.tsx` injects `<meta name="rin-beacon-url">` and `<meta name="rin-beacon-payload">`. The client enhancer sends a `POST /api/v1/analytics/visit` beacon (without `entryId`), which `sink.recordVisit` persists directly.
   - **Comments**: `server.ts` subscribes to `comment:after-create` and records `METRIC.COMMENT` (`1`) buckets.
   - **Optional Analytics Engine dual-write**: If a Workers Analytics Engine binding is configured on `env`, `prepareAnalyticsEventStatement` also calls `writeAnalyticsEnginePoint`.
2. **Normalization (`core/collector.ts`)**:
   - **Page path**: Strips origin, query string, hash, and locale prefixes (`SUPPORTED_LOCALES`), truncated to 96 characters.
   - **Region**: Reads Cloudflare `request.cf.country` / `cf-ipcountry` plus `regionCode` / `region`, producing `COUNTRY` or `COUNTRY:REGION` (`T1` maps to `TOR`, `XX` maps to `unknown`).
   - **IP**: Strips ports and IPv4-mapped `::ffff:` prefixes; IPv6 addresses are normalized to their `/64` prefix (e.g., `2001:db8:0:1::/64`) to protect privacy and limit cardinality.

## Manifest & Capabilities

| Field | Value |
| --- | --- |
| `manifestVersion` | `2` |
| `id` | `analytics-insights` |
| `kind` | `plugin` |
| `defaultEnabled` | `true` |
| `ownedTables` | `["analytics_buckets"]` |
| `server` | `./src/server.ts` |
| `ssr` | `./src/ssr.tsx` |
| `admin` | `./src/admin.ts` |
| `migrations` | `./src/migrations.ts` |
| `serverCapabilities.routes` | `["/v1/plugins/analytics-insights", "/v1/analytics"]` |
| `serverCapabilities.events` | `["comment:after-create"]` |
| `serverCapabilities.services` | `["cron"]` |

Server dependencies: `inject: { required: ["router", "cron"], optional: ["analytics"] }`.

## HTTP API, Cron, Events & Beacon Contract

### Admin HTTP API

All endpoints are mounted under `/api/v1/plugins/analytics-insights` and require `site:manage`:

| Method & Path | Query Params / Behavior |
| --- | --- |
| `GET /api/v1/plugins/analytics-insights/timeseries` | Params: `startAt` (Unix seconds), `endAt` (Unix seconds, max span 366 days), `granularity` (`auto` \| `5m` \| `1h` \| `6h` \| `1d`, default `auto`), `groupBy` (`metric` \| `page` \| `region` \| `ip`, default `metric`). Returns `timestamps`, stacked `visits` & `comments` series (top 24 series per chart; remaining keys rolled into `__other__`), and `storage` stats. Grouping by `page` resolves entry titles from `entry_translations`. |
| `GET /api/v1/plugins/analytics-insights/storage` | Returns per-tier row counts, estimated bytes (`~48 bytes/row`), last compaction timestamp, and last pruned row count. |
| `POST /api/v1/plugins/analytics-insights/compact` | Manually executes tiered compaction and returns `{ ok, rolled5mTo1h, rolled1hTo1d, prunedExpired, foldedTailRows, prunedOverflowRows, storage }`. |

### Cron Compaction & Retention Tiers

`server.ts` registers the `analytics-insights:compact` cron task, rolling older buckets upward and folding long-tail dimensions in a single batched pass:

| Tier (`tier`) | Step | Retention Window | Per-Bucket Cardinality Cap (`PAGE` / `IP`) |
| --- | --- | --- | --- |
| `0` (`FINE_5M`) | 300s (5m) | 48 hours | 40 (tail folded into `__other__`) |
| `1` (`HOURLY_1H`) | 3600s (1h) | 30 days | 60 (tail folded into `__other__`) |
| `2` (`DAILY_1D`) | 86400s (1d) | 365 days | 80 (tail folded into `__other__`) |

If total rows exceed `MAX_TOTAL_ROWS` (`100_000`), compaction tightens `IP` cardinality to `TIGHT_IP_CAP` (`20`) and prunes the oldest/lowest-count daily IP rows. Compaction metadata is persisted in `site_settings` under `analytics.insights.state`.

### Page-Level Meta Beacon Contract

`src/ssr.tsx` registers a `head:extra` slot:

- Returns `null` on `not_found` pages and on `entry` pages when `analytics` is enabled (because `analytics` already emits an element-level `data-rin-beacon-url` with `entryId`).
- On all other pages (home, archive, tags, moments, friends, search, or entry pages when `analytics` is disabled), it emits:

```html
<meta name="rin-beacon-url" content="/api/v1/analytics/visit" />
<meta name="rin-beacon-payload" content="{&quot;path&quot;:&quot;/archive&quot;}" />
```

When `@openrin/web-host`'s `enhancer.js` finds no `[data-rin-beacon-url]` element in the DOM, it reads `meta[name="rin-beacon-url"]` and `meta[name="rin-beacon-payload"]` and sends a `POST` beacon with `keepalive: true`.

## Database Tables & Migrations

Migration file: `src/migrations.ts` (`0001_init_analytics_insights.sql`).

### `analytics_buckets`

| Column | Type & Constraints | Description |
| --- | --- | --- |
| `tier` | `INTEGER NOT NULL` | `0` = 5m, `1` = 1h, `2` = 1d. |
| `dimension` | `INTEGER NOT NULL` | `0` = `TOTAL`, `1` = `PAGE`, `2` = `REGION`, `3` = `IP`. |
| `bucket_ts` | `INTEGER NOT NULL` | Unix timestamp floored to the tier step. |
| `metric` | `INTEGER NOT NULL` | `0` = `VISIT`, `1` = `COMMENT`. |
| `dim_key` | `TEXT NOT NULL` | Dimension key (e.g., `"all"`, `"/post/hello"`, `"US:CA"`, `"__other__"`). |
| `count` | `INTEGER NOT NULL DEFAULT 0` | Aggregated counter value. |

Composite primary key: `PRIMARY KEY (tier, dimension, bucket_ts, metric, dim_key)`, updated via `ON CONFLICT ... DO UPDATE SET count = analytics_buckets.count + excluded.count`.

## Configuration & Extension Notes

- **Independent toggling**: Enabled by default (`defaultEnabled: true`). Can be enabled or disabled independently of `analytics`; if `analytics` is disabled while `analytics-insights` remains enabled, entry pages automatically fall back to the `<meta name="rin-beacon-url">` beacon.
- **Admin UI**: Adds the `/insights` route under the **Content** sidebar section (admin-only).
- **Custom event ingestion**: Server plugins can integrate with the `analytics-insights-sink` service or invoke `recordAnalyticsEvent` from `core/collector.ts` to feed additional page/comment metrics into the same compaction pipeline.
