# Analytics Insights

`analytics-insights` visualizes visits and comments as stacked time-series charts across total, page path, region, and IP dimensions, with 3-tier automatic compaction to keep D1 compact.

**Plugin ID**: `analytics-insights` · **Default**: Yes · **Admin Entry**: Content → Insights (admin only) · **Optional Bindings**: `analyticsEngine`

- **Multi-dimension stacked charts**: HiDPI Canvas 2D charts with a dual-calendar range picker, linear/log scale toggle, and interactive legend.
- **Privacy normalization**: Strips host/query/locale from paths and collapses IPv6 addresses to `/64` prefixes.
- **3-tier auto compaction**: Hourly cron (`0 * * * *`) plus opportunistic background fallback automatically rolls `5m → 1h → 1d` buckets, garbage-collects orphan dictionary keys, and folds long-tail keys into `__other__`.
- **Independent toggle**: Works standalone even if `analytics` is disabled (falls back to Meta Beacon on entry pages).


## Screenshots

![Admin analytics insights with traffic chart, time ranges, and dimension tabs](/screenshots/plugin-analytics-insights-admin.webp)

## Using in Admin

1. Open **Admin → Insights** (`/insights`).
2. Pick a date range (up to 366 days), granularity (`auto` / `5m` / `1h` / `6h` / `1d`), and grouping (`metric` / `page` / `region` / `ip`).
3. Review estimated storage footprint in the panel footer and trigger **Compact Now** manually whenever needed.

> When Cloudflare Workers Analytics Engine is bound, visit events dual-write to Analytics Engine while `@openrin/server/cache-scope` keeps reporting isolated from page caches.

<details>
<summary>Developer Reference (API, 3-Tier Rollup, Schema & Meta Beacon)</summary>

### Capabilities & Entrypoints

- Entrypoints: `server`, `ssr`, `admin`, `migrations` (`ownedTables: ["analytics_buckets"]`)
- Services & hooks: Provides `analytics-insights-sink`; listens to `comment:after-create`; registers Cron `analytics-insights:compact`
- DI: `inject: { required: ["router", "cron"], optional: ["analytics"] }`

### Admin HTTP API (`analytics:view` to read, `site:manage` to compact)

| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/v1/plugins/analytics-insights/timeseries` | Params: `startAt`, `endAt` (≤ 366 days), `granularity`, `groupBy` (`metric`\|`page`\|`referer`\|`region`\|`ip`); Top-24 series plus `__other__`, resolves post titles for `page` |
| `GET` | `/api/v1/plugins/analytics-insights/recent` | Cursor-paginated raw access logs from `analytics_events` (`limit`, `beforeId`, `metric`, escaped `search`, title enrichment, `Cache-Control: no-store`) |
| `GET` | `/api/v1/plugins/analytics-insights/storage` | Live counts and byte estimates across `analytics_rollups`, `analytics_dict`, `analytics_events` (incl. pending compaction), and last compaction metadata |
| `POST` | `/api/v1/plugins/analytics-insights/compact` | Trigger full compaction and return pruned counts (skips D1 bookmark, `Cache-Control: no-store`) |

### Compact Binary Storage & Auto-Compaction

- `analytics_events`: Single-row write-ahead buffer (`AUTOINCREMENT` PK) retaining up to 500 recent events (max 7 days).
- `analytics_dict`: Integer dictionary table (`AUTOINCREMENT` PK + `UNIQUE(dim, val)`) with orphan GC.
- `analytics_rollups`: `WITHOUT ROWID` table (PK `(tier, bucket_ts)`) with scalar `visits`/`comments` columns and ULEB128 delta-varint binary `payload` BLOB.
- `wrangler.jsonc` enables `"triggers": { "crons": ["0 * * * *"] }` by default (opt out via `WORKER_CRONS=off`), backed by a 30-minute isolate-gated `TASK_QUEUE` opportunistic fallback (compacts when ≥ 1 hour has elapsed).
- Legacy `analytics_buckets` rows remain readable and are drained automatically with zero data loss.

### Meta Beacon Contract

`src/ssr.tsx` injects into `head:extra` on non-entry pages (and entry pages when `analytics` is off):

```html
<meta name="rin-beacon-url" content="/api/v1/analytics/visit" />
<meta name="rin-beacon-payload" content="{&quot;path&quot;:&quot;/archive&quot;}" />
```

</details>
