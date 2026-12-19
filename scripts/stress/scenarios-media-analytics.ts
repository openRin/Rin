/// <reference types="bun" />
import { TIER } from "../../plugins/analytics-insights/src/core/index.ts";
import { findUnusedMediaAssetIds } from "../../plugins/media/src/lib/media-unused.ts";
import { fetchMediaMetadataForUrls } from "../../plugins/media/src/server/fast-reader.ts";
import { MIRROR_FULL_ENTRIES_CHUNK_SIZE } from "../../plugins/r2-mirror/src/mirror/plan-queries.ts";
import { PUBLISHED_SQL } from "../../plugins/r2-mirror/src/mirror/types.ts";
import { assertCond, explainPlan, type ScenarioResult, type StressContext } from "./harness.ts";

export async function runMediaAnalyticsScenarios(ctx: StressContext): Promise<ScenarioResult[]> {
  const results: ScenarioResult[] = [];
  const { db, d1, stats, nowSec } = ctx;

  // 1. Media v_media_url_metadata covering seek + real fetchMediaMetadataForUrls
  {
    const failures: string[] = [];
    const viewSql =
      "SELECT asset_url, blurhash, asset_width, asset_height, variant_id, asset_id, preset, variant_width, variant_height, variant_key, variant_url, variant_mime_type, variant_size_bytes, variant_created_at FROM v_media_url_metadata WHERE asset_url IN (?, ?, ?)";
    const urls = [
      "/blob/uploads/asset-1.webp",
      "/blob/uploads/asset-600.webp",
      "/blob/uploads/asset-1200.webp",
    ];
    const plan = explainPlan(db, viewSql, urls).join(" | ");
    const planOk =
      plan.includes("COVERING INDEX media_assets_url_meta_idx") &&
      plan.includes("media_variants_asset_preset_unique") &&
      !plan.includes("TEMP B-TREE");
    assertCond(failures, planOk, `v_media_url_metadata plan fail: ${plan}`);

    ctx.resetStats();
    const start = performance.now();
    const meta = await fetchMediaMetadataForUrls(d1, urls);
    const latencyMs = performance.now() - start;
    const targetUrl = urls[1]!;
    const vList =
      meta.variantsByUrl instanceof Map
        ? meta.variantsByUrl.get(targetUrl)
        : (meta.variantsByUrl as Readonly<Record<string, readonly unknown[]>>)[targetUrl];
    const vCount = vList?.length ?? 0;
    assertCond(failures, vCount === 3, `Expected 3 variants for asset-600, got ${vCount}`);
    assertCond(failures, stats.rtts === 1, `Expected 1 RTT, got ${stats.rtts}`);

    results.push({
      name: "Media v_media_url_metadata covering seek",
      category: "media-analytics",
      planOk,
      planSummary: "COVERING media_assets_url_meta_idx",
      rtts: stats.rtts,
      queries: stats.queries,
      wireBytes: stats.wireBytes,
      latencyMs,
      passed: failures.length === 0,
      failures,
      notes: `variants=${vCount}`,
    });
  }

  // 2. media_variants_key_idx + blurhash-missing exact 500 + users_avatar_url_idx
  {
    const failures: string[] = [];
    const varKeySql = "SELECT id, asset_id FROM media_variants WHERE key = ?";
    const missingCountSql =
      "SELECT COUNT(*) AS cnt FROM media_assets WHERE mime_type IN ('image/png', 'image/jpeg', 'image/webp', 'image/avif') AND blurhash = ''";
    const missingPageSql =
      "SELECT id, url, mime_type, width, height FROM media_assets WHERE mime_type IN ('image/png', 'image/jpeg', 'image/webp', 'image/avif') AND blurhash = '' ORDER BY id ASC LIMIT ?";
    const avatarSql =
      "SELECT id, username, display_name, avatar_url FROM users WHERE avatar_url IS NOT NULL AND avatar_url != ''";

    const varKeyPlan = explainPlan(db, varKeySql, ["uploads/asset-100-sm.webp"]).join(" | ");
    const missPlan = explainPlan(db, missingPageSql, [50]).join(" | ");
    const avatarPlan = explainPlan(db, avatarSql).join(" | ");
    const planOk =
      varKeyPlan.includes("media_variants_key_idx") &&
      missPlan.includes("media_assets_missing_blurhash_idx") &&
      !missPlan.includes("TEMP B-TREE") &&
      avatarPlan.includes("COVERING INDEX users_avatar_url_idx");
    assertCond(
      failures,
      planOk,
      `Media index plan fail: varKey=${varKeyPlan}; miss=${missPlan}; avatar=${avatarPlan}`,
    );

    ctx.resetStats();
    const start = performance.now();
    const vRow = await d1
      .prepare(varKeySql)
      .bind("uploads/asset-100-sm.webp")
      .first<{ id: number }>();
    const missCount = await d1.prepare(missingCountSql).first<{ cnt: number }>();
    const missPage = await d1.prepare(missingPageSql).bind(50).all<{ id: number }>();
    const avatars = await d1.prepare(avatarSql).all<{ id: number }>();
    const latencyMs = performance.now() - start;

    assertCond(failures, Boolean(vRow?.id), "Expected variant key match");
    assertCond(
      failures,
      missCount?.cnt === 500,
      `Expected exact 500 missing blurhash, got ${missCount?.cnt}`,
    );
    assertCond(failures, missPage.results.length === 50, "Expected 50 missing blurhash page rows");
    assertCond(
      failures,
      avatars.results.length > 1000,
      `Expected >1000 user avatars, got ${avatars.results.length}`,
    );

    results.push({
      name: "Media variants key, blurhash=500 & avatars",
      category: "media-analytics",
      planOk,
      planSummary: "variants_key + missing_blurhash + users_avatar",
      rtts: stats.rtts,
      queries: stats.queries,
      wireBytes: stats.wireBytes,
      latencyMs,
      passed: failures.length === 0,
      failures,
      notes: `missingBlurhash=${missCount?.cnt}, avatars=${avatars.results.length}`,
    });
  }

  // 3. Analytics overview (entry_stats_pv_idx covering SUM(pv) >= 12M + top-10)
  {
    const failures: string[] = [];
    const sumSql = "SELECT COALESCE(SUM(pv), 0) AS total_pv FROM entry_stats";
    const topSql =
      "SELECT s.entry_id, e.slug, s.pv, COALESCE((SELECT t.title FROM entry_translations t WHERE t.entry_id = s.entry_id ORDER BY t.sort_order ASC, t.id ASC LIMIT 1), e.slug) AS title FROM entry_stats s INNER JOIN entries e ON s.entry_id = e.id ORDER BY s.pv DESC LIMIT 10";
    const sumPlan = explainPlan(db, sumSql).join(" | ");
    const topPlan = explainPlan(db, topSql).join(" | ");
    const planOk =
      sumPlan.includes("COVERING INDEX entry_stats_pv_idx") &&
      topPlan.includes("entry_stats_pv_idx") &&
      !topPlan.includes("TEMP B-TREE");
    assertCond(failures, planOk, `Analytics overview plan fail: sum=${sumPlan}; top=${topPlan}`);

    ctx.resetStats();
    const start = performance.now();
    const [sumRes, topRes] = await d1.batch([d1.prepare(sumSql), d1.prepare(topSql)]);
    const latencyMs = performance.now() - start;
    const totalPv = Number(
      (sumRes?.results?.[0] as { total_pv?: number } | undefined)?.total_pv ?? 0,
    );
    const topCount = topRes?.results?.length ?? 0;
    assertCond(failures, totalPv >= 12_000_000, `Expected total PV >= 12M, got ${totalPv}`);
    assertCond(failures, topCount === 10, `Expected 10 top entries, got ${topCount}`);
    assertCond(failures, stats.rtts === 1, `Expected 1 RTT batch, got ${stats.rtts}`);

    results.push({
      name: "Analytics overview (SUM PV + top-10)",
      category: "media-analytics",
      planOk,
      planSummary: "COVERING entry_stats_pv_idx, 0 temp B-tree",
      rtts: stats.rtts,
      queries: stats.queries,
      wireBytes: stats.wireBytes,
      latencyMs,
      passed: failures.length === 0,
      failures,
      notes: `totalPV=${totalPv.toLocaleString("en-US")}, top=${topCount}`,
    });
  }

  // 4. r2-mirror incremental tag CTE + keyset-chunked full sync
  {
    const failures: string[] = [];
    const tagCteSql = `WITH target_tags(tag_id) AS MATERIALIZED (SELECT DISTINCT tag_id FROM entry_tags WHERE entry_id IN (?, ?, ?)) SELECT t.slug, COUNT(*) AS cnt FROM target_tags tt CROSS JOIN tags t ON t.id = tt.tag_id CROSS JOIN entry_tags et ON et.tag_id = tt.tag_id CROSS JOIN entries e ON e.id = et.entry_id WHERE e.type = 'post' AND e.listed = 1 AND e.${PUBLISHED_SQL} GROUP BY t.slug`;
    const firstChunkSql = `SELECT id, slug, type, listed, published_at, updated_at FROM entries WHERE type IN ('post', 'page') AND ${PUBLISHED_SQL} ORDER BY id ASC LIMIT ?`;
    const nextChunkSql = `SELECT id, slug, type, listed, published_at, updated_at FROM entries WHERE id > ? AND type IN ('post', 'page') AND ${PUBLISHED_SQL} ORDER BY id ASC LIMIT ?`;

    const tagPlan = explainPlan(db, tagCteSql, [1, 2, 3]).join(" | ");
    const nextPlan = explainPlan(db, nextChunkSql, [
      MIRROR_FULL_ENTRIES_CHUNK_SIZE,
      MIRROR_FULL_ENTRIES_CHUNK_SIZE,
    ]).join(" | ");
    const planOk =
      tagPlan.includes("MATERIALIZE target_tags") &&
      tagPlan.includes("entry_tags_tag_idx") &&
      nextPlan.includes("INTEGER PRIMARY KEY (rowid>?)") &&
      !nextPlan.includes("TEMP B-TREE");
    assertCond(failures, planOk, `r2-mirror plan fail: tag=${tagPlan}; next=${nextPlan}`);

    ctx.resetStats();
    const start = performance.now();
    const tagRes = await d1.prepare(tagCteSql).bind(1, 2, 3).all<{ slug: string; cnt: number }>();

    let totalEntries = 0;
    let chunks = 0;
    let maxChunkWireBytes = 0;
    let lastId: number | null = null;
    while (true) {
      const beforeBytes = stats.wireBytes;
      const pageRes =
        lastId === null
          ? await d1
              .prepare(firstChunkSql)
              .bind(MIRROR_FULL_ENTRIES_CHUNK_SIZE)
              .all<{ id: number; type: string }>()
          : await d1
              .prepare(nextChunkSql)
              .bind(lastId, MIRROR_FULL_ENTRIES_CHUNK_SIZE)
              .all<{ id: number; type: string }>();
      const chunkWireBytes = stats.wireBytes - beforeBytes;
      if (chunkWireBytes > maxChunkWireBytes) maxChunkWireBytes = chunkWireBytes;
      const page = pageRes.results;
      if (page.length === 0) break;
      chunks += 1;
      totalEntries += page.length;
      if (page.length < MIRROR_FULL_ENTRIES_CHUNK_SIZE) break;
      lastId = page[page.length - 1]!.id;
    }
    const latencyMs = performance.now() - start;

    assertCond(failures, tagRes.results.length > 0, "Expected materialized tag counts");
    // 14,000 listed + 500 unlisted + 200 password-protected + 500 pages = 15,200 published (non-scheduled)
    assertCond(
      failures,
      totalEntries === 15_200,
      `Expected 15,200 full-sync entries, got ${totalEntries}`,
    );
    assertCond(
      failures,
      maxChunkWireBytes <= 350 * 1024,
      `Expected max chunk wire bytes <= 350 KB, got ${(maxChunkWireBytes / 1024).toFixed(1)} KB`,
    );

    results.push({
      name: "r2-mirror tag CTE & keyset full sync",
      category: "media-analytics",
      planOk,
      planSummary: "MATERIALIZE + rowid>?, 0 temp B-tree",
      rtts: stats.rtts,
      queries: stats.queries,
      wireBytes: stats.wireBytes,
      latencyMs,
      passed: failures.length === 0,
      failures,
      notes: `tags=${tagRes.results.length}, full=${totalEntries}, chunks=${chunks}, maxChunkKB=${(maxChunkWireBytes / 1024).toFixed(1)}`,
    });
  }

  // 5. Media cleanup-unused indexed fast path (20k media, 0 media_variants queries)
  {
    const failures: string[] = [];
    db.prepare(
      "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES ('media.refs_indexed', 'true', 0, ?)",
    ).run(ctx.nowIso);

    ctx.resetStats();
    const start = performance.now();
    const res = await findUnusedMediaAssetIds(d1, { maxUnused: 5000, chunkSize: 1000 });
    const latencyMs = performance.now() - start;

    const variantQueries = stats.sqlLog.filter((s) => s.includes("media_variants")).length;
    const countQueries = stats.sqlLog.filter((s) => /COUNT\(\*\)/i.test(s)).length;
    assertCond(failures, res.usedFastPath, "Expected findUnusedMediaAssetIds fast path");
    assertCond(
      failures,
      variantQueries === 0,
      `Expected 0 media_variants queries, got ${variantQueries}`,
    );
    assertCond(failures, countQueries === 0, `Expected 0 COUNT(*) queries, got ${countQueries}`);
    assertCond(
      failures,
      res.unusedIds.length === 500,
      `Expected 500 unused dirty media assets, got ${res.unusedIds.length}`,
    );
    assertCond(
      failures,
      latencyMs < 5000,
      `Media cleanup-unused latency too high: ${latencyMs.toFixed(1)} ms`,
    );

    const planOk = res.usedFastPath && variantQueries === 0 && countQueries === 0;
    results.push({
      name: "Media cleanup-unused indexed fast path",
      category: "media-analytics",
      planOk,
      planSummary: "keyset id>? + PK media_references, 0 variants",
      rtts: stats.rtts,
      queries: stats.queries,
      wireBytes: stats.wireBytes,
      latencyMs,
      passed: failures.length === 0,
      failures,
      notes: `unused=${res.unusedIds.length}, variantQ=${variantQueries}`,
    });
  }

  // 6. analytics_buckets compactor prefix seeks & cardinality folding (real delete run last)
  {
    const failures: string[] = [];
    const cutoff = nowSec - 30 * 86400;
    const deleteSql =
      "DELETE FROM analytics_buckets WHERE tier = ? AND dimension IN (0, 1, 2, 3) AND bucket_ts < ?";
    const foldSql =
      "WITH ranked AS (SELECT rowid, tier, ROW_NUMBER() OVER (PARTITION BY tier, dimension, bucket_ts, metric ORDER BY count DESC, dim_key ASC) AS rn FROM analytics_buckets WHERE tier IN (0, 1) AND dimension IN (1, 3) AND dim_key != ?) SELECT rowid FROM ranked WHERE rn > 40";

    const deletePlan = explainPlan(db, deleteSql, [TIER.FINE_5M, cutoff]).join(" | ");
    const foldPlan = explainPlan(db, foldSql, ["__other__"]).join(" | ");
    const planOk =
      /tier=\? AND dimension=\? AND bucket_ts<\?/.test(deletePlan) &&
      /tier=\? AND dimension=\?/.test(foldPlan);
    assertCond(failures, planOk, `Compactor plan fail: del=${deletePlan}; fold=${foldPlan}`);

    ctx.resetStats();
    const start = performance.now();
    const visitsRow = await d1
      .prepare("SELECT COALESCE(SUM(count), 0) AS total_visits FROM analytics_buckets")
      .first<{ total_visits: number }>();
    const foldRows = await d1.prepare(foldSql).bind("__other__").all<{ rowid: number }>();
    const delInfo = await d1.prepare(deleteSql).bind(TIER.FINE_5M, cutoff).run();
    const latencyMs = performance.now() - start;

    const totalVisits = Number(visitsRow?.total_visits ?? 0);
    assertCond(failures, totalVisits >= 15_000_000, `Expected visits >= 15M, got ${totalVisits}`);
    assertCond(
      failures,
      delInfo.meta.changes === 60_000,
      `Expected 60,000 expired tier-0 deleted, got ${delInfo.meta.changes}`,
    );
    assertCond(
      failures,
      latencyMs < 5000,
      `Compactor latency too high: ${latencyMs.toFixed(1)} ms`,
    );

    results.push({
      name: "analytics_buckets compactor & folding",
      category: "media-analytics",
      planOk,
      planSummary: "PK prefix tier/dim/bucket_ts seeks",
      rtts: stats.rtts,
      queries: stats.queries,
      wireBytes: stats.wireBytes,
      latencyMs,
      passed: failures.length === 0,
      failures,
      notes: `visits=${totalVisits.toLocaleString("en-US")}, folded=${foldRows.results.length}, del=${delInfo.meta.changes}`,
    });
  }

  return results;
}
