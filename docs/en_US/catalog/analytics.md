# Analytics

`analytics` provides cookie-free, privacy-first article page views (PV) and unique visitor (UV) estimates without third-party scripts.

**Plugin ID**: `analytics` · **Default**: Yes · **Admin Entry**: Dashboard widget · **Optional Bindings**: `rateLimiter`

- **Privacy-first deduplication**: Stores only `SHA-256(ip | userAgent | YYYY-MM-DD)` inside HyperLogLog registers—never raw IPs or tracking cookies.
- **SSR + silent refresh**: Renders current PV/UV in initial HTML, then sends a lightweight beacon when visible to update numbers in place.
- **Single-batch synergy**: When `analytics-insights` is enabled, updates both `entry_stats` and time-series buckets in a single D1 `batch()`.


## Screenshots

![Admin overview dashboard displaying site traffic and content stats](/screenshots/admin-dashboard.webp)

## Using in Admin & Privacy Notes

- Displays total PV, entry counts, pending comments/friends, and **Top 10** posts on **Admin → Dashboard**.
- Any theme that renders `entry:meta` gets PV/UV counters automatically.
- Set `RIN_FORCE_PLUGINS="analytics"` to lock it on; disabling under **Admin → Modules** immediately returns `403 MODULE_DISABLED` on visit reports.

<details>
<summary>Developer Reference (API, MCP, HLL & Beacon Contract)</summary>

### Capabilities & Collaboration

- Entrypoints: `server`, `ssr`, `admin`, `migrations` (`ownedTables: ["entry_stats"]`)
- Cache safety: Visit mutations call `setCacheScope(c, "none")` and `skipD1Bookmark(c)` from `@openrin/server/cache-scope`.
- Synergy: Calls `analytics-insights-sink` inside the same D1 batch when present.
- Extension event: `GET /api/v1/admin/analytics/overview` fires `analytics:overview-batch` serially so plugins like `comments` and `friends` can contribute counts.

### HTTP API & MCP

| Kind | Path / Tool | Auth / Limit | Description |
| :--- | :--- | :--- | :--- |
| HTTP | `GET /api/v1/analytics/stats/:entryId` | Public, `no-store` | Fetch `{ entryId, pv, uv }` |
| HTTP | `POST /api/v1/analytics/visit` | Public (120 / 60s) | With `{ entryId, path? }` updates `entry_stats`; with `{ path }` only forwards to `analytics-insights-sink` |
| HTTP | `GET /api/v1/admin/analytics/overview` | `site:manage` | Overview metrics and Top 10 entries |
| MCP | `get_analytics_overview` | `site:manage` (read-only) | Returns overview stats for AI clients |

### Database Table (`0001_init_analytics.sql`)

- `entry_stats`: `entry_id` (PK, cascade delete), `pv` (atomic increment), `hll_data` (Base64-encoded **1024-byte** HyperLogLog register array, $p = 10, m = 1024$, with Linear Counting for small cardinalities), `updated_at`.

### Element-Level Beacon Contract

`ssr.addSlot("entry:meta")` emits a node with `needsEnhancer: true`. `@openrin/web-host`'s `enhancer.js` posts with `keepalive: true` when visible and replaces `__KEY__` placeholders:

```html
<span
  data-rin-beacon-url="/api/v1/analytics/visit"
  data-rin-beacon-payload='{"entryId":42}'
  data-rin-beacon-template="· __PV__ views · __UV__ visitors"
>
  · 128 views · 94 visitors
</span>
```

When any `[data-rin-beacon-url]` element exists on a page, `enhancer.js` skips `<meta name="rin-beacon-url">` to avoid double counting.

</details>
