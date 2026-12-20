# Analytics Insights

`analytics-insights` visualizes visits and comments as stacked time-series charts across total, page path, region, and IP dimensions, with 3-tier automatic compaction to keep D1 compact.

**Plugin ID**: `analytics-insights` · **Default**: Yes · **Admin Entry**: Content → Insights (admin only) · **Optional Bindings**: `analyticsEngine`

- **Multi-dimension stacked charts**: HiDPI Canvas 2D charts with a dual-calendar range picker, linear/log scale toggle, and interactive legend.
- **Privacy normalization**: Strips host/query/locale from paths and collapses IPv6 addresses to `/64` prefixes.
- **3-tier auto compaction**: Cron rolls `5m → 1h → 1d` buckets and folds long-tail keys into `__other__` to cap D1 growth.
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

### Admin HTTP API (`site:manage`)

| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/v1/plugins/analytics-insights/timeseries` | Params: `startAt`, `endAt` (≤ 366 days), `granularity`, `groupBy` (`metric`\|`page`\|`region`\|`ip`); Top-24 series plus `__other__`, resolves post titles for `page` |
| `GET` | `/api/v1/plugins/analytics-insights/storage` | Per-tier row counts, estimated bytes (~48 B/row), and last compaction stats |
| `POST` | `/api/v1/plugins/analytics-insights/compact` | Trigger full compaction and return pruned counts |

### 3-Tier Rollup Retention

| Tier | Step | Retention | Per-Bucket Cap (`PAGE` / `IP`) |
| :--- | :--- | :--- | :--- |
| `0` (`FINE_5M`) | 300s (5m) | 48 hours | 40 (overflow → `__other__`) |
| `1` (`HOURLY_1H`) | 3600s (1h) | 30 days | 60 (overflow → `__other__`) |
| `2` (`DAILY_1D`) | 86400s (1d) | 365 days | 80 (overflow → `__other__`) |

When total rows exceed `MAX_TOTAL_ROWS` (`100_000`), the compactor tightens `IP` cap to `20` and trims the oldest daily `IP` rows. Compaction state lives at `site_settings` key `analytics.insights.state`.

### Database Table (`0001_init_analytics_insights.sql`)

- `analytics_buckets`: composite PK `(tier, dimension, bucket_ts, metric, dim_key)` with atomic `ON CONFLICT ... DO UPDATE` counter increments.
  - `dimension`: `0` = `TOTAL`, `1` = `PAGE`, `2` = `REGION`, `3` = `IP`
  - `metric`: `0` = `VISIT`, `1` = `COMMENT`

### Meta Beacon Contract

`src/ssr.tsx` injects into `head:extra` on non-entry pages (and entry pages when `analytics` is off):

```html
<meta name="rin-beacon-url" content="/api/v1/analytics/visit" />
<meta name="rin-beacon-payload" content="{&quot;path&quot;:&quot;/archive&quot;}" />
```

</details>
