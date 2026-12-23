import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { BLOG_SETTING_KEYS } from "@openrin/blog-core/contracts";
import type { RinEnv } from "@openrin/server";
import { ANALYTICS_MIGRATIONS } from "../../plugins/analytics/src/migrations.ts";
import {
  compactAnalyticsBuckets,
  METRIC,
  parseCompactionStateJson,
  recordAnalyticsEvent,
  TIER,
} from "../../plugins/analytics-insights/src/core/index.ts";
import { ANALYTICS_INSIGHTS_MIGRATIONS } from "../../plugins/analytics-insights/src/migrations.ts";
import { queryAnalyticsTimeseries } from "../../plugins/analytics-insights/src/server/query.ts";
import { registerEntriesMediaHooks } from "../../plugins/entries/src/server/media-hooks.ts";
import { runMediaRefsBackfillChunk } from "../../plugins/media/src/lib/media-usage-backfill.ts";
import { MEDIA_MIGRATIONS } from "../../plugins/media/src/migrations.ts";
import {
  fetchMediaMetadataForUrls,
  mediaMetadataSql,
} from "../../plugins/media/src/server/fast-reader.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";

const ROOT_MIGRATIONS = [
  "0000_init.sql",
  "0001_moment_translations.sql",
  "0002_entry_translation_order.sql",
  "0003_analytics_timeseries.sql",
  "0004_default_show_untranslated.sql",
  "0005_media_variants.sql",
  "0006_plugin_storage.sql",
  "0007_edge_static_engine.sql",
  "0008_perf_indexes.sql",
  "0009_cleanup_static_and_media_refs.sql",
  "0010_friends_rank_key.sql",
  "0011_entry_password.sql",
  "0012_entry_pinned_at.sql",
  "0014_media_analytics_perf_indexes.sql",
  "0016_analytics_compact_storage.sql",
];

function explainDetails(sqlite: Database, sql: string, params: unknown[] = []): string[] {
  const rows = sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(params as never[])) as Array<{
    detail: string;
  }>;
  return rows.map((r) => r.detail);
}

function execMigrationIgnoreDuplicateCols(sqlite: Database, sql: string): void {
  for (const stmt of sql.split(";")) {
    const trimmed = stmt.trim();
    if (!trimmed) continue;
    try {
      sqlite.exec(trimmed);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/duplicate column name/i.test(msg)) throw err;
    }
  }
}

function setupFullSchema(): Database {
  const sqlite = new Database(":memory:");
  for (const file of ROOT_MIGRATIONS) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, `../../migrations/${file}`), "utf8"));
  }
  for (const mig of MEDIA_MIGRATIONS) {
    if (mig.name === "0001_init_media.sql") continue;
    execMigrationIgnoreDuplicateCols(sqlite, mig.sql);
  }
  for (const mig of ANALYTICS_MIGRATIONS) {
    if (mig.name === "0001_init_analytics.sql") continue;
    execMigrationIgnoreDuplicateCols(sqlite, mig.sql);
  }
  return sqlite;
}

describe("media, analytics, analytics-insights, and r2-mirror SQL plans", () => {
  test("root 0014 migration applies cleanly without plugin blurhash migration", () => {
    const sqlite = new Database(":memory:");
    for (const file of ROOT_MIGRATIONS) {
      sqlite.exec(readFileSync(resolve(import.meta.dir, `../../migrations/${file}`), "utf8"));
    }
    const indexes = sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
      .all() as Array<{ name: string }>;
    const names = new Set(indexes.map((i) => i.name));
    expect(names.has("media_variants_asset_idx")).toBe(false);
    expect(names.has("media_variants_key_idx")).toBe(true);
    expect(names.has("entry_stats_pv_idx")).toBe(true);
    expect(names.has("users_avatar_url_idx")).toBe(true);
  });

  test("media metadata LEFT JOIN uses covering index and has no temp B-tree", () => {
    const sqlite = setupFullSchema();
    const details = explainDetails(sqlite, mediaMetadataSql(2), ["/blob/a.jpg", "/blob/b.jpg"]);
    const joined = details.join("\n");
    expect(joined).toContain("COVERING INDEX media_assets_url_meta_idx");
    expect(joined).toContain("media_variants_asset_preset_unique");
    expect(joined).toContain("LEFT-JOIN");
    expect(joined).not.toContain("TEMP B-TREE");
  });

  test("media_variants_key_idx, media_assets_missing_blurhash_idx, and users_avatar_url_idx are used", () => {
    const sqlite = setupFullSchema();

    const variantKeyPlan = explainDetails(
      sqlite,
      "SELECT id, asset_id FROM media_variants WHERE key = ?",
      ["uploads/2026/12/a.webp"],
    ).join("\n");
    expect(variantKeyPlan).toContain("media_variants_key_idx");

    const missingBlurhashPlan = explainDetails(
      sqlite,
      "SELECT id, url, mime_type, width, height FROM media_assets WHERE mime_type IN ('image/png', 'image/jpeg', 'image/webp', 'image/avif') AND blurhash = '' ORDER BY id ASC LIMIT ?",
      [50],
    ).join("\n");
    expect(missingBlurhashPlan).toContain("media_assets_missing_blurhash_idx");
    expect(missingBlurhashPlan).not.toContain("TEMP B-TREE");

    const avatarPlan = explainDetails(
      sqlite,
      "SELECT id, username, display_name, avatar_url FROM users WHERE avatar_url IS NOT NULL AND avatar_url != ''",
    ).join("\n");
    expect(avatarPlan).toContain("COVERING INDEX users_avatar_url_idx");
  });

  test("entry_stats_pv_idx and analytics_events_ts_idx are dropped for 1x hot-path D1 write multiplier", () => {
    const sqlite = setupFullSchema();
    const entryStatsIndexes = sqlite.prepare("PRAGMA index_list(entry_stats)").all() as Array<{
      name: string;
    }>;
    expect(entryStatsIndexes).toHaveLength(0);

    const insightsDb = new Database(":memory:");
    try {
      for (const mig of ANALYTICS_INSIGHTS_MIGRATIONS) {
        execMigrationIgnoreDuplicateCols(insightsDb, mig.sql);
      }
      const eventIndexes = insightsDb
        .prepare("PRAGMA index_list(analytics_events)")
        .all() as Array<{
        name: string;
      }>;
      expect(eventIndexes).toHaveLength(0);
    } finally {
      insightsDb.close();
    }

    const sumPlan = explainDetails(sqlite, "SELECT COALESCE(SUM(pv), 0) FROM entry_stats").join(
      "\n",
    );
    expect(sumPlan).not.toContain("entry_stats_pv_idx");

    const topPlan = explainDetails(
      sqlite,
      "SELECT s.entry_id, s.pv FROM entry_stats s ORDER BY s.pv DESC LIMIT 10",
    ).join("\n");
    expect(topPlan).not.toContain("entry_stats_pv_idx");
  });

  test("analytics_buckets compactor uses tier/dimension/bucket_ts prefix seeks", () => {
    const sqlite = setupFullSchema();
    const deletePlan = explainDetails(
      sqlite,
      "DELETE FROM analytics_buckets WHERE tier = ? AND dimension IN (0, 1, 2, 3) AND bucket_ts < ?",
      [TIER.FINE_5M, 1_700_000_000],
    ).join("\n");
    expect(deletePlan).toMatch(/tier=\? AND dimension=\? AND bucket_ts<\?/);

    const foldPlan = explainDetails(
      sqlite,
      "WITH ranked AS (SELECT rowid, tier, ROW_NUMBER() OVER (PARTITION BY tier, dimension, bucket_ts, metric ORDER BY count DESC, dim_key ASC) AS rn FROM analytics_buckets WHERE tier IN (0, 1) AND dimension IN (1, 3) AND dim_key != ?) SELECT rowid FROM ranked WHERE rn > 40",
      ["__other__"],
    ).join("\n");
    expect(foldPlan).toMatch(/tier=\? AND dimension=\?/);
  });

  test("r2-mirror incremental tag query uses materialized target_tags CTE", () => {
    const sqlite = setupFullSchema();
    const tagPlan = explainDetails(
      sqlite,
      "WITH target_tags(tag_id) AS MATERIALIZED (SELECT DISTINCT tag_id FROM entry_tags WHERE entry_id IN (?, ?)) SELECT t.slug, COUNT(*) AS cnt FROM target_tags tt CROSS JOIN tags t ON t.id = tt.tag_id CROSS JOIN entry_tags et ON et.tag_id = tt.tag_id CROSS JOIN entries e ON e.id = et.entry_id WHERE e.type = 'post' AND e.listed = 1 AND e.status = 'published' AND (e.published_at IS NULL OR e.published_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) GROUP BY t.slug",
      [1, 2],
    ).join("\n");
    expect(tagPlan).toContain("MATERIALIZE target_tags");
    expect(tagPlan).toContain("entry_tags_tag_idx");
  });

  test("fetchMediaMetadataForUrls uses the direct join and sorts variants by width", async () => {
    const sqlite = setupFullSchema();
    sqlite
      .prepare(
        "INSERT INTO media_assets (id, key, url, mime_type, size_bytes, width, height, blurhash, storage_backend, created_at) VALUES (1, 'uploads/a.png', '/blob/uploads/a.png', 'image/png', 1000, 1600, 900, 'LEHV6nWB2yk8pyo0adR*.7kCMdnj', 'r2', '2026-01-01T00:00:00Z')",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO media_variants (asset_id, preset, width, height, key, url, mime_type, size_bytes, created_at) VALUES (1, 'lg', 1200, 675, 'uploads/a-lg.webp', '/blob/uploads/a-lg.webp', 'image/webp', 500, '2026-01-01T00:00:00Z'), (1, 'sm', 480, 270, 'uploads/a-sm.webp', '/blob/uploads/a-sm.webp', 'image/webp', 200, '2026-01-01T00:00:00Z')",
      )
      .run();

    const d1 = createSqliteD1Mock(sqlite);
    const { variantsByUrl, blurhashByUrl } = await fetchMediaMetadataForUrls(d1, [
      "/blob/uploads/a.png",
    ]);
    const variants = variantsByUrl.get("/blob/uploads/a.png") ?? [];
    expect(variants.map((v) => v.width)).toEqual([480, 1200]);
    expect(blurhashByUrl.get("/blob/uploads/a.png")?.blurhash).toBe("LEHV6nWB2yk8pyo0adR*.7kCMdnj");

    // Hydration is independent of the legacy view.
    sqlite.exec("DROP VIEW v_media_url_metadata");
    const fallback = await fetchMediaMetadataForUrls(d1, ["/blob/uploads/a.png"]);
    expect(fallback.variantsByUrl.get("/blob/uploads/a.png")?.map((v) => v.width)).toEqual([
      480, 1200,
    ]);
    expect(fallback.blurhashByUrl.get("/blob/uploads/a.png")?.blurhash).toBe(
      "LEHV6nWB2yk8pyo0adR*.7kCMdnj",
    );
  });

  test("media hydration tolerates missing blurhash and a missing variants table", async () => {
    const sqlite = new Database(":memory:");
    sqlite.exec(MEDIA_MIGRATIONS[0]!.sql);
    sqlite.exec(`INSERT INTO media_assets (id, key, url, mime_type, size_bytes, width, height, storage_backend, created_at)
      VALUES (7, 'original', '/blob/a.png', 'image/png', 100, 640, 480, 'r2', '2026-01-01');
      INSERT INTO media_variants (asset_id, preset, width, height, key, url, mime_type, size_bytes, created_at)
      VALUES (7, 'sm', 320, 240, 'small', '/blob/b.webp', 'image/webp', 50, '2026-01-01');`);
    const d1 = createSqliteD1Mock(sqlite);
    const urls = ["/blob/a.png"];
    expect(
      (await fetchMediaMetadataForUrls(d1, urls)).variantsByUrl.get(urls[0]!)?.[0]?.assetId,
    ).toBe(7);
    sqlite.exec("DROP TABLE media_variants");
    const legacy = await fetchMediaMetadataForUrls(d1, urls);
    expect(legacy.variantsByUrl.size).toBe(0);
    expect(legacy.blurhashByUrl.get(urls[0]!)?.width).toBe(640);
    sqlite.close();
  });

  test("compactor persists tierCounts and queryAnalyticsTimeseries skips GROUP BY tier", async () => {
    const sqlite = setupFullSchema();
    const d1 = createSqliteD1Mock(sqlite);
    const nowSec = 1_765_800_000;

    await recordAnalyticsEvent(d1, {
      metric: METRIC.VISIT,
      pagePath: "/post/hello",
      ip: "203.0.113.10",
      region: "US",
      nowSec: nowSec - 600,
    });
    const compactRes = await compactAnalyticsBuckets(d1, { nowSec });
    expect(compactRes.storage.totalRows).toBe(1);
    expect(compactRes.storage.tiers.fine5m).toBe(1);

    const stateRow = sqlite
      .prepare("SELECT value_json FROM site_settings WHERE key = ?")
      .get(BLOG_SETTING_KEYS.ANALYTICS_INSIGHTS_STATE) as { value_json: string } | null;
    const parsedState = parseCompactionStateJson(stateRow?.value_json);
    expect(parsedState.tierCounts).toEqual({ fine5m: 1, hourly1h: 0, daily1d: 0 });

    const seenSql: string[] = [];
    const wrappedD1 = {
      ...d1,
      prepare(sql: string) {
        seenSql.push(sql);
        return d1.prepare(sql);
      },
    } as unknown as D1Database;

    const ts = await queryAnalyticsTimeseries(wrappedD1, {
      startAt: nowSec - 3600,
      endAt: nowSec + 300,
      granularity: "5m",
      groupBy: "page",
      nowSec,
    });
    expect(ts.storage.totalRows).toBe(1);
    expect(seenSql.some((s) => /GROUP BY tier/i.test(s))).toBe(false);
  });

  test("analytics_rollups WITHOUT ROWID uses PK range scan with no temp B-tree", () => {
    const sqlite = setupFullSchema();
    const plan = explainDetails(
      sqlite,
      "SELECT bucket_ts, visits, comments FROM analytics_rollups WHERE tier IN (0, 1, 2) AND bucket_ts >= ? AND bucket_ts < ?",
      [1_700_000_000, 1_700_086_400],
    ).join("\n");
    expect(plan).toMatch(/PRIMARY KEY|analytics_rollups/);
    expect(plan).not.toContain("TEMP B-TREE");
  });

  test("backfill chunk supports keyset afterId pagination", async () => {
    const sqlite = setupFullSchema();
    const now = "2026-01-01T00:00:00Z";
    sqlite
      .prepare(
        "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', 'hash', 'admin', 'active', ?, ?)",
      )
      .run(now, now);
    for (let id = 1; id <= 3; id++) {
      sqlite
        .prepare(
          "INSERT INTO entries (id, slug, type, status, author_id, cover_image, created_at, updated_at, published_at) VALUES (?, ?, 'post', 'published', 1, ?, ?, ?, ?)",
        )
        .run(id, `post-${id}`, `/blob/uploads/img-${id}.png`, now, now, now);
      sqlite
        .prepare(
          "INSERT INTO entry_translations (entry_id, locale, title, sort_order, updated_at) VALUES (?, 'en', ?, 0, ?)",
        )
        .run(id, `Post ${id}`, now);
    }

    const queued: unknown[] = [];
    const d1 = createSqliteD1Mock(sqlite);
    const env = {
      DB: d1,
      TASK_QUEUE: {
        send: async (msg: unknown) => {
          queued.push(msg);
        },
      },
    } as unknown as RinEnv;

    const testEmitter = {
      async serial(name: string, payload: unknown) {
        if (name === "media:collect-live-refs") {
          registerEntriesMediaHooks(payload as never);
        }
      },
    } as never;

    const chunk1 = await runMediaRefsBackfillChunk(d1, env, 0, 2, "entries", 0, testEmitter);
    expect(chunk1.done).toBe(false);
    expect(chunk1.processedEntries).toBe(2);
    expect((queued[0] as { data?: { afterId?: number } }).data?.afterId).toBe(2);

    const chunk2 = await runMediaRefsBackfillChunk(d1, env, 0, 2, "entries", 2, testEmitter);
    expect(chunk2.done).toBe(true);
    expect(chunk2.processedEntries).toBe(1);

    const refs = sqlite
      .prepare("SELECT ref_id FROM media_references WHERE ref_kind = 'entry' ORDER BY ref_id ASC")
      .all() as Array<{ ref_id: number }>;
    const distinctEntryIds = [...new Set(refs.map((r) => r.ref_id))];
    expect(distinctEntryIds).toEqual([1, 2, 3]);
  });
});
