import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createPublicAnalyticsApp } from "../../../../plugins/analytics/src/routes-public.ts";
import { createInsightsVisitSink } from "../../../../plugins/analytics-insights/src/core/collector.ts";
import {
  compactAnalyticsBuckets,
  DIMENSION,
  METRIC,
  normalizeIpKey,
  normalizePagePath,
  normalizeRegionKey,
  recordAnalyticsEvent,
  TIER,
} from "../../../../plugins/analytics-insights/src/core/index.ts";
import { queryAnalyticsTimeseries } from "../../../../plugins/analytics-insights/src/query.ts";
import { createApiApp, type RinEnv } from "../index.ts";
import { handleScheduled } from "../runtime.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";
import { TEST_BUILTIN_PLUGINS } from "./test-plugins.ts";

function setupDb() {
  const sqlite = new Database(":memory:");
  for (const file of [
    "../../../../node_modules/@openrin/db/migrations/0000_init.sql",
    "../../../../node_modules/@openrin/db/migrations/0001_moment_translations.sql",
    "../../../../node_modules/@openrin/db/migrations/0002_entry_translation_order.sql",
    "../../../../node_modules/@openrin/db/migrations/0003_analytics_timeseries.sql",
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
    expect(first.rolled5mTo1h).toBeGreaterThan(0);
    expect(first.prunedExpired).toBe(1);
    expect(first.foldedTailRows).toBeGreaterThan(0);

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
    const dbOther = sqlite
      .prepare(
        "SELECT count FROM analytics_buckets WHERE tier = ? AND dimension = ? AND dim_key = '__other__'",
      )
      .get(TIER.FINE_5M, DIMENSION.IP) as { count: number } | null;
    expect(dbOther?.count).toBe(5);

    const oldTotal = await queryAnalyticsTimeseries(d1, {
      startAt: old1hTs - 86400,
      endAt: nowSec + 300,
      granularity: "auto",
      groupBy: "metric",
      nowSec,
    });
    expect(oldTotal.visits.total).toBe(47);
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
});
