import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createApiApp, type RinEnv } from "@openrin/server";
import { handleScheduled } from "@openrin/server/runtime";
import { createPublicAnalyticsApp } from "../../plugins/analytics/src/server/routes-public.ts";
import { createInsightsVisitSink } from "../../plugins/analytics-insights/src/core/collector.ts";
import {
  compactAnalyticsBuckets,
  DIMENSION,
  METRIC,
  normalizeIpKey,
  normalizePagePath,
  normalizeRegionKey,
  recordAnalyticsEvent,
  TIER,
} from "../../plugins/analytics-insights/src/core/index.ts";
import { queryAnalyticsTimeseries } from "../../plugins/analytics-insights/src/server/query.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";
import { TEST_BUILTIN_PLUGINS } from "./test-plugins.ts";

function setupDb() {
  const sqlite = new Database(":memory:");
  for (const file of [
    "../../migrations/0000_init.sql",
    "../../migrations/0001_moment_translations.sql",
    "../../migrations/0002_entry_translation_order.sql",
    "../../migrations/0003_analytics_timeseries.sql",
    "../../migrations/0006_plugin_storage.sql",
    "../../migrations/0016_analytics_compact_storage.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, file), "utf8"));
  }

  const now = new Date().toISOString();
  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', 'hash', 'admin', 'active', ?, ?)",
    )
    .run(now, now);
  sqlite
    .prepare(
      "INSERT INTO entries (id, slug, type, status, author_id, created_at, updated_at, published_at) VALUES (1, 'hello-world', 'post', 'published', 1, ?, ?, ?)",
    )
    .run(now, now, now);
  sqlite
    .prepare(
      "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text, sort_order, updated_at) VALUES (1, 'zh-CN', '你好世界', '', '', '', '', 0, ?)",
    )
    .run(now);
  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, updated_at) VALUES ('modules.states', ?, ?)",
    )
    .run(JSON.stringify({ analytics: true, "analytics-insights": true, comments: true }), now);

  const d1 = createSqliteD1Mock(sqlite);
  return { sqlite, d1, env: { DB: d1 } as unknown as RinEnv };
}

describe("analytics-insights normalization", () => {
  test("normalizes IPv4, masks IPv6 to /64, and parses CF region", () => {
    expect(normalizeIpKey("203.0.113.10:54321")).toBe("203.0.113.10");
    expect(normalizeIpKey("::ffff:198.51.100.2")).toBe("198.51.100.2");
    expect(normalizeIpKey("2001:0db8:0001:0002:abcd:ef01:2345:6789")).toBe("2001:db8:1:2::/64");
    expect(normalizePagePath("/zh-CN/post/hello-world/?ref=rss#top")).toBe("/post/hello-world");
    expect(normalizePagePath("/en/")).toBe("/");

    const req = new Request("https://rin.example/", {
      headers: { "cf-ipcountry": "JP" },
    });
    expect(normalizeRegionKey(req)).toBe("JP");
    const torReq = new Request("https://rin.example/", {
      headers: { "cf-ipcountry": "T1" },
    });
    expect(normalizeRegionKey(torReq)).toBe("TOR");
  });
});

describe("analytics-insights recording, compaction, and queries", () => {
  test("records visit and comment buckets and queries across dimensions with title enrichment", async () => {
    const { d1 } = setupDb();
    const nowSec = 1_765_800_000;

    await recordAnalyticsEvent(d1, {
      metric: METRIC.VISIT,
      pagePath: "/zh-CN/post/hello-world",
      ip: "203.0.113.10",
      region: "CN:SH",
      nowSec,
    });
    await recordAnalyticsEvent(d1, {
      metric: METRIC.VISIT,
      pagePath: "/post/hello-world",
      ip: "203.0.113.10",
      region: "CN:SH",
      nowSec: nowSec + 60,
    });
    await recordAnalyticsEvent(d1, {
      metric: METRIC.COMMENT,
      pagePath: "/post/hello-world",
      ip: "198.51.100.5",
      region: "US:CA",
      nowSec: nowSec + 120,
    });

    const pageView = await queryAnalyticsTimeseries(d1, {
      startAt: nowSec - 3600,
      endAt: nowSec + 600,
      granularity: "5m",
      groupBy: "page",
      nowSec: nowSec + 600,
    });
    expect(pageView.visits.total).toBe(2);
    expect(pageView.comments.total).toBe(1);
    expect(pageView.visits.series[0]?.id).toBe("/post/hello-world");
    expect(pageView.visits.series[0]?.label).toBe("你好世界");
    expect(pageView.visits.series[0]?.sublabel).toBe("/post/hello-world");

    const ipView = await queryAnalyticsTimeseries(d1, {
      startAt: nowSec - 3600,
      endAt: nowSec + 600,
      granularity: "5m",
      groupBy: "ip",
      nowSec: nowSec + 600,
    });
    expect(ipView.visits.series[0]?.id).toBe("203.0.113.10");
    expect(ipView.comments.series[0]?.id).toBe("198.51.100.5");
  });

  test("idempotently rolls 5m -> 1h -> 1d, prunes >365d, and folds high-cardinality tails", async () => {
    const { d1, sqlite } = setupDb();
    const nowSec = 1_765_800_000;
    const old5mTs = nowSec - 72 * 3600; // older than 48h -> rolls to 1h
    const old1hTs = nowSec - 40 * 86400; // older than 30d -> rolls to 1d
    const expired1dTs = nowSec - 400 * 86400; // older than 365d -> pruned

    // Insert 45 distinct IPs in one 5m bucket (cap for 5m is 40 -> 5 folded to __other__)
    for (let i = 1; i <= 45; i++) {
      await recordAnalyticsEvent(d1, {
        metric: METRIC.VISIT,
        pagePath: "/",
        ip: `192.0.2.${i}`,
        region: "US",
        nowSec: nowSec - 300,
      });
    }

    await recordAnalyticsEvent(d1, {
      metric: METRIC.VISIT,
      pagePath: "/archive",
      ip: "203.0.113.88",
      region: "JP",
      nowSec: old5mTs,
    });
    await recordAnalyticsEvent(d1, {
      metric: METRIC.VISIT,
      pagePath: "/friends",
      ip: "203.0.113.89",
      region: "SG",
      nowSec: old1hTs,
    });
    sqlite
      .prepare(
        "INSERT INTO analytics_buckets (tier, dimension, bucket_ts, metric, dim_key, count) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(TIER.DAILY_1D, DIMENSION.TOTAL, expired1dTs, METRIC.VISIT, "all", 99);

    const first = await compactAnalyticsBuckets(d1, { nowSec });
    expect(first.foldedTailRows).toBeGreaterThan(0);

    // Advance time so existing tier-0/tier-1 rollup rows roll up 5m -> 1h -> 1d and expire
    const after72h = await compactAnalyticsBuckets(d1, { nowSec: nowSec + 72 * 3600 });
    expect(after72h.rolled5mTo1h).toBe(1);
    const after40d = await compactAnalyticsBuckets(d1, { nowSec: nowSec + 40 * 86400 });
    expect(after40d.rolled1hTo1d).toBeGreaterThan(0);
    const after400d = await compactAnalyticsBuckets(d1, { nowSec: nowSec + 400 * 86400 });
    expect(after400d.prunedExpired).toBeGreaterThan(0);

    // Re-seed fresh scenario for idempotency & query assertions
    sqlite.exec(
      "DELETE FROM analytics_rollups; DELETE FROM analytics_dict; DELETE FROM analytics_events; DELETE FROM site_settings WHERE key = 'analytics.insights.state';",
    );
    for (let i = 1; i <= 45; i++) {
      await recordAnalyticsEvent(d1, {
        metric: METRIC.VISIT,
        pagePath: "/",
        ip: `192.0.2.${i}`,
        region: "US",
        nowSec: nowSec - 300,
      });
    }
    await recordAnalyticsEvent(d1, {
      metric: METRIC.VISIT,
      pagePath: "/archive",
      ip: "203.0.113.88",
      region: "JP",
      nowSec: old5mTs,
    });
    await recordAnalyticsEvent(d1, {
      metric: METRIC.VISIT,
      pagePath: "/friends",
      ip: "203.0.113.89",
      region: "SG",
      nowSec: old1hTs,
    });
    await compactAnalyticsBuckets(d1, { nowSec });

    // Second run must be completely idempotent (zero double counting)
    const second = await compactAnalyticsBuckets(d1, { nowSec });
    expect(second.rolled5mTo1h).toBe(0);
    expect(second.rolled1hTo1d).toBe(0);
    expect(second.prunedExpired).toBe(0);

    const recentIp = await queryAnalyticsTimeseries(d1, {
      startAt: nowSec - 3600,
      endAt: nowSec + 300,
      granularity: "5m",
      groupBy: "ip",
      nowSec,
    });
    expect(recentIp.visits.total).toBe(45);
    expect(recentIp.visits.series.some((s) => s.id === "__other__" && s.total === 21)).toBe(true);
    const otherBucketRow = sqlite
      .prepare("SELECT payload FROM analytics_rollups WHERE tier = ? LIMIT 1")
      .get(TIER.FINE_5M) as { payload: Uint8Array } | null;
    expect(otherBucketRow).not.toBeNull();

    const oldTotal = await queryAnalyticsTimeseries(d1, {
      startAt: old1hTs - 86400,
      endAt: nowSec + 300,
      granularity: "auto",
      groupBy: "metric",
      nowSec,
    });
    expect(oldTotal.visits.total).toBe(47);
  });

  test("migrates legacy analytics_buckets rows with zero loss, keeps AUTOINCREMENT safe, and GCs orphan dict keys", async () => {
    const { d1, sqlite } = setupDb();
    const nowSec = 1_765_800_000;
    const recentTs = Math.floor((nowSec - 600) / 300) * 300;
    const expiredTs = Math.floor((nowSec - 400 * 86400) / 86400) * 86400;

    // Seed legacy rows directly
    sqlite
      .prepare(
        "INSERT INTO analytics_buckets (tier, dimension, bucket_ts, metric, dim_key, count) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(TIER.FINE_5M, DIMENSION.TOTAL, recentTs, METRIC.VISIT, "all", 7);
    sqlite
      .prepare(
        "INSERT INTO analytics_buckets (tier, dimension, bucket_ts, metric, dim_key, count) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(TIER.FINE_5M, DIMENSION.PAGE, recentTs, METRIC.VISIT, "/legacy-page", 7);

    // Seed an orphan dict entry and an expired event
    sqlite
      .prepare("INSERT INTO analytics_dict (dim, val) VALUES (?, ?)")
      .run(DIMENSION.PAGE, "/orphan-page");
    await recordAnalyticsEvent(d1, {
      metric: METRIC.VISIT,
      pagePath: "/expired-page",
      ip: "198.51.100.77",
      region: "US",
      nowSec: expiredTs,
    });

    // Query before compaction sees both legacy and uncompacted event
    const beforeCompact = await queryAnalyticsTimeseries(d1, {
      startAt: nowSec - 3600,
      endAt: nowSec + 300,
      granularity: "5m",
      groupBy: "page",
      nowSec,
    });
    expect(beforeCompact.visits.total).toBe(7);

    const compacted = await compactAnalyticsBuckets(d1, { nowSec });
    expect(compacted.storage.legacyRows ?? 0).toBe(0);
    expect(compacted.storage.totalRows).toBe(1);

    // Legacy table drained completely
    const legacyLeft = sqlite.prepare("SELECT COUNT(*) AS cnt FROM analytics_buckets").get() as {
      cnt: number;
    };
    expect(legacyLeft.cnt).toBe(0);

    // Orphan dict entry was GC'd while /legacy-page stays
    const dictVals = (
      sqlite.prepare("SELECT val FROM analytics_dict").all() as Array<{ val: string }>
    ).map((r) => r.val);
    expect(dictVals).toContain("/legacy-page");
    expect(dictVals).not.toContain("/orphan-page");

    // Delete all events and verify AUTOINCREMENT keeps ID monotonic (never resets to 1)
    sqlite.exec("DELETE FROM analytics_events");
    await recordAnalyticsEvent(d1, {
      metric: METRIC.VISIT,
      pagePath: "/after-prune",
      ip: "203.0.113.55",
      region: "JP",
      nowSec,
    });
    const newEvent = sqlite
      .prepare("SELECT id FROM analytics_events ORDER BY id DESC LIMIT 1")
      .get() as { id: number };
    expect(newEvent.id).toBeGreaterThan(1);

    const afterNew = await queryAnalyticsTimeseries(d1, {
      startAt: nowSec - 3600,
      endAt: nowSec + 300,
      granularity: "5m",
      groupBy: "page",
      nowSec,
    });
    expect(afterNew.visits.total).toBe(8);
  });

  test("skips concurrent compaction when active fenced lease lock is held", async () => {
    const { d1, sqlite } = setupDb();
    const nowSec = 1_765_800_000;
    const futureExpiresAt = Date.now() + 30_000;
    sqlite
      .prepare(
        "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES ('analytics.insights.compact_lock', ?, 0, ?)",
      )
      .run(
        JSON.stringify({ token: "other-isolate", expiresAt: futureExpiresAt }),
        new Date().toISOString(),
      );

    await recordAnalyticsEvent(d1, {
      metric: METRIC.VISIT,
      pagePath: "/locked",
      ip: "203.0.113.1",
      region: "US",
      nowSec,
    });

    const skipped = await compactAnalyticsBuckets(d1, { nowSec });
    expect(skipped.rolled5mTo1h).toBe(0);
    const rollupCount = sqlite.prepare("SELECT COUNT(*) AS cnt FROM analytics_rollups").get() as {
      cnt: number;
    };
    expect(rollupCount.cnt).toBe(0);

    // Other isolate's lock must NOT be deleted when skipped
    const lockRow = sqlite
      .prepare("SELECT value_json FROM site_settings WHERE key = 'analytics.insights.compact_lock'")
      .get() as { value_json: string } | null;
    expect(lockRow?.value_json).toContain("other-isolate");
  });

  test("drains late writes to analytics_buckets after legacyMigrated=true and handles corrupt state JSON safely", async () => {
    const { d1, sqlite } = setupDb();
    const nowSec = 1_765_800_000;
    const bucketTs = Math.floor((nowSec - 300) / 300) * 300;
    sqlite
      .prepare(
        "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES ('analytics.insights.state', ?, 0, ?)",
      )
      .run(JSON.stringify({ legacyMigrated: true, compactedUpToId: 0 }), new Date().toISOString());

    sqlite
      .prepare(
        "INSERT INTO analytics_buckets (tier, dimension, bucket_ts, metric, dim_key, count) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(TIER.FINE_5M, DIMENSION.TOTAL, bucketTs, METRIC.VISIT, "all", 5);

    const drained = await compactAnalyticsBuckets(d1, { nowSec });
    expect(drained.storage.totalRows).toBe(1);
    const legacyLeft = sqlite.prepare("SELECT COUNT(*) AS cnt FROM analytics_buckets").get() as {
      cnt: number;
    };
    expect(legacyLeft.cnt).toBe(0);

    sqlite
      .prepare(
        "UPDATE site_settings SET value_json = '{bad-json' WHERE key = 'analytics.insights.state'",
      )
      .run();
    const ts = await queryAnalyticsTimeseries(d1, {
      startAt: nowSec - 3600,
      endAt: nowSec + 300,
      granularity: "5m",
      groupBy: "metric",
      nowSec,
    });
    expect(ts.visits.total).toBe(5);
    await expect(compactAnalyticsBuckets(d1, { nowSec })).rejects.toThrow();
  });

  test("aborts dict GC on undecodable payload and preserves legacy counts on pre-0016 DB", async () => {
    const { d1, sqlite } = setupDb();
    const { gcOrphanDictKeys } = await import(
      "../../plugins/analytics-insights/src/core/compactor-dict.ts"
    );
    const { readBucketStorageStats } = await import(
      "../../plugins/analytics-insights/src/core/compactor-stats.ts"
    );

    sqlite
      .prepare("INSERT INTO analytics_dict (dim, val) VALUES (?, ?)")
      .run(DIMENSION.PAGE, "/keep-me");
    sqlite
      .prepare(
        "INSERT INTO analytics_rollups (tier, bucket_ts, visits, comments, payload) VALUES (?, ?, 1, 0, ?)",
      )
      .run(TIER.FINE_5M, 1_765_800_000, new Uint8Array([99, 1, 2]));
    expect(await gcOrphanDictKeys(d1)).toBe(0);
    const dictCount = sqlite.prepare("SELECT COUNT(*) AS cnt FROM analytics_dict").get() as {
      cnt: number;
    };
    expect(dictCount.cnt).toBe(1);

    const pre0016 = new Database(":memory:");
    pre0016.exec(readFileSync(resolve(import.meta.dir, "../../migrations/0000_init.sql"), "utf8"));
    pre0016.exec(
      readFileSync(
        resolve(import.meta.dir, "../../migrations/0003_analytics_timeseries.sql"),
        "utf8",
      ),
    );
    pre0016
      .prepare(
        "INSERT INTO analytics_buckets (tier, dimension, bucket_ts, metric, dim_key, count) VALUES (0, 0, 1765800000, 0, 'all', 3)",
      )
      .run();
    const preStats = await readBucketStorageStats(createSqliteD1Mock(pre0016));
    expect(preStats.totalRows).toBe(1);
    expect(preStats.estimatedBytes).toBe(48);
  });

  test("gates public path beacons and admin routes when analytics-insights is disabled", async () => {
    const { sqlite, env } = setupDb();
    const publicApp = createPublicAnalyticsApp(() => createInsightsVisitSink());
    const apiApp = createApiApp({ plugins: TEST_BUILTIN_PLUGINS });

    // Enabled path-only beacon works
    const okRes = await publicApp.fetch(
      new Request("https://rin.example/api/v1/analytics/visit", {
        method: "POST",
        headers: { "Content-Type": "application/json", "cf-ipcountry": "CN" },
        body: JSON.stringify({ path: "/archive" }),
      }),
      env,
    );
    expect(okRes.status).toBe(200);

    // Disable analytics-insights
    sqlite
      .prepare("UPDATE site_settings SET value_json = ? WHERE key = 'modules.states'")
      .run(JSON.stringify({ analytics: true, "analytics-insights": false }));

    const blockedBeacon = await publicApp.fetch(
      new Request("https://rin.example/api/v1/analytics/visit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: "/archive" }),
      }),
      env,
    );
    expect(blockedBeacon.status).toBe(403);

    // Admin token setup for module-disabled check on plugin API
    const rawToken = "rin_pat_test_insights";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rawToken));
    const tokenHash = [...new Uint8Array(digest)]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    sqlite
      .prepare(
        "INSERT INTO api_tokens (user_id, name, token_hash, prefix, scopes_json, created_at) VALUES (1, 'test', ?, 'rin_pat_t', '[\"*\"]', ?)",
      )
      .run(tokenHash, new Date().toISOString());

    const blockedAdmin = await apiApp.fetch(
      new Request("https://rin.example/v1/plugins/analytics-insights/storage", {
        headers: { Authorization: `Bearer ${rawToken}` },
      }),
      env,
    );
    expect(blockedAdmin.status).toBe(404);

    // handleScheduled runs compaction cleanly
    await handleScheduled(
      {} as ScheduledController,
      env,
      {} as ExecutionContext,
      TEST_BUILTIN_PLUGINS,
    );
  });

  test("opportunistic compaction runs when stale and respects 30m isolate gate and 1h DB interval", async () => {
    const { d1 } = setupDb();
    const { maybeRunOpportunisticCompaction, resetOpportunisticCompactionGate } = await import(
      "../../plugins/analytics-insights/src/core/compactor.ts"
    );
    const { readBucketStorageStats } = await import(
      "../../plugins/analytics-insights/src/core/compactor-stats.ts"
    );
    const nowSec = 1_765_800_000;
    await recordAnalyticsEvent(d1, {
      metric: METRIC.VISIT,
      pagePath: "/auto-compact",
      ip: "203.0.113.42",
      region: "CN",
      nowSec,
    });

    resetOpportunisticCompactionGate();
    expect(await maybeRunOpportunisticCompaction(d1, nowSec)).toBe(true);
    const liveAfter = await readBucketStorageStats(d1);
    expect(liveAfter.totalRows).toBe(1);
    expect(liveAfter.dictEntries).toBe(4);
    expect(liveAfter.rawEvents).toBe(1);
    expect(liveAfter.uncompactedEvents).toBe(0);

    // Within 30-min isolate gate -> skips without touching DB
    expect(await maybeRunOpportunisticCompaction(d1, nowSec + 600)).toBe(false);

    // After 30-min isolate gate, still < 1h since lastCompactedAt -> skips compaction
    expect(await maybeRunOpportunisticCompaction(d1, nowSec + 2_000)).toBe(false);

    // After >= 1h since lastCompactedAt -> runs again cleanly
    expect(await maybeRunOpportunisticCompaction(d1, nowSec + 4_000)).toBe(true);
  });

  test("sanitizes referers, aggregates groupBy=referer across uncompacted + compacted data, and paginates recent logs safely", async () => {
    const { d1, sqlite } = setupDb();
    const { normalizeRefererKey, sanitizeRefererUrl } = await import(
      "../../plugins/analytics-insights/src/core/referer.ts"
    );
    const { queryRecentAnalyticsEvents } = await import(
      "../../plugins/analytics-insights/src/server/recent.ts"
    );

    // XSS, credentials, hash, self-referer, internal, external normalization
    expect(sanitizeRefererUrl("javascript:alert(1)", "https://rin.example", "/post/a")).toBe("");
    expect(sanitizeRefererUrl("data:text/html,hi", "https://rin.example", "/post/a")).toBe("");
    expect(
      sanitizeRefererUrl(
        "https://user:pass@www.Google.com/search?q=rin&token=secret#frag",
        "https://rin.example",
        "/post/a",
      ),
    ).toBe("https://www.google.com/search");
    expect(sanitizeRefererUrl("/\\evil.com", "https://rin.example", "/post/a")).toBe("");
    expect(
      sanitizeRefererUrl("https://rin.example/post/a?foo=1", "https://rin.example", "/post/a"),
    ).toBe("");
    expect(
      sanitizeRefererUrl(
        "https://rin.example/zh-CN/archive/?p=2",
        "https://rin.example",
        "/post/a",
      ),
    ).toBe("/archive");
    expect(normalizeRefererKey("")).toBe("direct");
    expect(normalizeRefererKey("/archive")).toBe("internal");
    expect(normalizeRefererKey("https://www.google.com/search?q=rin")).toBe("google.com");

    const nowSec = 1_765_800_000;
    await recordAnalyticsEvent(d1, {
      metric: METRIC.VISIT,
      pagePath: "/post/hello-world",
      ip: "203.0.113.10",
      region: "CN:SH",
      referer: "https://www.github.com/openRin/Rin",
      siteOrigin: "https://rin.example",
      nowSec,
    });
    await compactAnalyticsBuckets(d1, { nowSec });

    // Add uncompacted events (internal + direct + LIKE wildcard test)
    await recordAnalyticsEvent(d1, {
      metric: METRIC.VISIT,
      pagePath: "/post/hello-world",
      ip: "198.51.100.2",
      region: "US",
      referer: "https://rin.example/archive",
      siteOrigin: "https://rin.example",
      nowSec: nowSec + 60,
    });
    await recordAnalyticsEvent(d1, {
      metric: METRIC.COMMENT,
      pagePath: "/post/100%_test",
      ip: "198.51.100.3",
      region: "JP",
      referer: "",
      siteOrigin: "https://rin.example",
      nowSec: nowSec + 120,
    });

    const refTs = await queryAnalyticsTimeseries(d1, {
      startAt: nowSec - 3600,
      endAt: nowSec + 600,
      granularity: "5m",
      groupBy: "referer",
      nowSec: nowSec + 600,
    });
    expect(refTs.visits.total).toBe(2);
    expect(refTs.visits.series.map((s) => s.id).sort()).toEqual(["github.com", "internal"]);
    expect(refTs.comments.series[0]?.id).toBe("direct");

    const page1 = await queryRecentAnalyticsEvents(d1, { limit: 2, metric: "all" });
    expect(page1.items).toHaveLength(2);
    expect(page1.hasMore).toBe(true);
    expect(page1.totalBuffered).toBe(3);
    expect(page1.items[0]?.metric).toBe("comment");
    expect(page1.items[1]?.pageTitle).toBe("你好世界");
    expect(page1.items[1]?.refererKey).toBe("internal");

    const page2 = await queryRecentAnalyticsEvents(d1, {
      limit: 2,
      beforeId: page1.nextCursor ?? undefined,
      metric: "all",
    });
    expect(page2.items).toHaveLength(1);
    expect(page2.hasMore).toBe(false);
    expect(page2.items[0]?.refererKey).toBe("github.com");

    // Escaped LIKE search matches literal 100%_ without acting as SQL wildcard
    const literalSearch = await queryRecentAnalyticsEvents(d1, {
      limit: 10,
      metric: "all",
      search: "100%_",
    });
    expect(literalSearch.items).toHaveLength(1);
    expect(literalSearch.items[0]?.path).toBe("/post/100%_test");

    // Verify EXPLAIN QUERY PLAN uses PK reverse scan with zero TEMP B-TREE
    const plan = sqlite
      .prepare(
        "EXPLAIN QUERY PLAN SELECT id, ts FROM analytics_events WHERE id < ? ORDER BY id DESC LIMIT 50",
      )
      .all(999) as Array<{ detail: string }>;
    const detail = plan.map((r) => r.detail).join("\n");
    expect(detail).not.toContain("TEMP B-TREE");
  });
});
