/// <reference types="bun" />
import { loadCommentNotificationBatch } from "../../plugins/comments/src/server/comment-notifications-query.ts";
import {
  FRIENDS_ORDER_BY,
  NEXT_APPEND_RANK_KEY_SQL,
  reorderFriend,
} from "../../plugins/friends/src/server/friends-reorder.ts";
import { assertCond, explainPlan, type ScenarioResult, type StressContext } from "./harness.ts";

export async function runSocialScenarios(ctx: StressContext): Promise<ScenarioResult[]> {
  const results: ScenarioResult[] = [];
  const { db, d1, stats } = ctx;

  // 1. Comments pending count (exact 150) & pending list
  {
    const failures: string[] = [];
    const countSql = "SELECT COUNT(*) AS total FROM comments c WHERE c.status = ?";
    const listSql =
      "SELECT c.id FROM comments c WHERE c.status = ? ORDER BY c.created_at DESC, c.id DESC LIMIT 20 OFFSET 0";
    const countPlan = explainPlan(db, countSql, ["pending"]).join(" | ");
    const listPlan = explainPlan(db, listSql, ["pending"]).join(" | ");
    const planOk =
      countPlan.includes("comments_status_created_idx") &&
      !countPlan.includes("TEMP B-TREE") &&
      listPlan.includes("comments_status_created_idx") &&
      !listPlan.includes("TEMP B-TREE");
    assertCond(failures, planOk, `Comments pending plan fail: ${countPlan}; ${listPlan}`);

    ctx.resetStats();
    const start = performance.now();
    const countRow = await d1.prepare(countSql).bind("pending").first<{ total: number }>();
    const listRes = await d1.prepare(listSql).bind("pending").all<{ id: number }>();
    const latencyMs = performance.now() - start;
    assertCond(
      failures,
      countRow?.total === 150,
      `Expected exact 150 pending comments, got ${countRow?.total}`,
    );
    assertCond(failures, listRes.results.length === 20, `Expected 20 pending rows`);

    results.push({
      name: "Comments pending count & list",
      category: "social",
      planOk,
      planSummary: "comments_status_created_idx, 0 temp B-tree",
      rtts: stats.rtts,
      queries: stats.queries,
      wireBytes: stats.wireBytes,
      latencyMs,
      passed: failures.length === 0,
      failures,
      notes: `pending=${countRow?.total}`,
    });
  }

  // 2. Comments unfiltered list & parent_id / viral entry seeks
  {
    const failures: string[] = [];
    const unfiltSql =
      "SELECT c.id FROM comments c ORDER BY c.created_at DESC, c.id DESC LIMIT 20 OFFSET 0";
    const parentSql = "UPDATE comments SET parent_id = NULL WHERE parent_id = ?";
    const entrySql = "SELECT id FROM comments WHERE entry_id = ? ORDER BY created_at DESC LIMIT 50";
    const unfiltPlan = explainPlan(db, unfiltSql).join(" | ");
    const parentPlan = explainPlan(db, parentSql, [1]).join(" | ");
    const entryPlan = explainPlan(db, entrySql, [1]).join(" | ");
    const planOk =
      unfiltPlan.includes("comments_created_at_idx") &&
      !unfiltPlan.includes("TEMP B-TREE") &&
      parentPlan.includes("comments_parent_id_idx") &&
      entryPlan.includes("comments_entry_created_idx") &&
      !entryPlan.includes("TEMP B-TREE");
    assertCond(
      failures,
      planOk,
      `Comments seek plan fail: unfilt=${unfiltPlan}; parent=${parentPlan}; entry=${entryPlan}`,
    );

    ctx.resetStats();
    const start = performance.now();
    const unfilt = await d1.prepare(unfiltSql).all<{ id: number }>();
    const viral = await d1.prepare(entrySql).bind(1).all<{ id: number }>();
    const latencyMs = performance.now() - start;
    assertCond(
      failures,
      unfilt.results.length === 20 && viral.results.length === 50,
      "Unexpected row counts",
    );

    results.push({
      name: "Comments unfiltered & parent/viral seeks",
      category: "social",
      planOk,
      planSummary: "created_at/parent_id/entry_created idx",
      rtts: stats.rtts,
      queries: stats.queries,
      wireBytes: stats.wireBytes,
      latencyMs,
      passed: failures.length === 0,
      failures,
      notes: `unfilt=${unfilt.results.length}, viral=${viral.results.length}`,
    });
  }

  // 3. v_comment_entry_summaries pre-aggregation + distinct count + notification batch 1 RTT
  {
    const failures: string[] = [];
    const viewSql =
      "SELECT * FROM v_comment_entry_summaries ORDER BY latest_comment_at DESC LIMIT 20";
    const distinctSql = "SELECT COUNT(DISTINCT entry_id) AS total FROM comments";
    const plan = explainPlan(db, viewSql).join(" | ");
    const distinctPlan = explainPlan(db, distinctSql).join(" | ");
    const planOk =
      plan.includes("CO-ROUTINE agg") &&
      plan.includes("comments_entry_status_idx") &&
      plan.includes("entry_translations_entry_order_idx") &&
      (distinctPlan.includes("COVERING INDEX comments_entry_created_idx") ||
        distinctPlan.includes("COVERING INDEX comments_entry_status_idx")) &&
      !distinctPlan.includes("TEMP B-TREE");
    assertCond(
      failures,
      planOk,
      `v_comment_entry_summaries plan fail: view=${plan}; distinct=${distinctPlan}`,
    );

    const expectedDistinct =
      (
        db.prepare("SELECT COUNT(*) AS c FROM v_comment_entry_summaries").get() as {
          c: number;
        } | null
      )?.c ?? -1;

    ctx.resetStats();
    const start = performance.now();
    const topSummaries = await d1
      .prepare(viewSql)
      .all<{ entry_id: number; total_count: number; pending_count: number }>();
    const distinctRow = await d1.prepare(distinctSql).first<{ total: number }>();
    const viralSum = await d1
      .prepare("SELECT SUM(total_count) AS s FROM v_comment_entry_summaries WHERE entry_id <= 10")
      .first<{ s: number }>();
    const notif = await loadCommentNotificationBatch(d1, [1, 2, 3]);
    const latencyMs = performance.now() - start;
    assertCond(
      failures,
      distinctRow?.total === expectedDistinct,
      `Expected ${expectedDistinct} distinct commented entries, got ${distinctRow?.total}`,
    );
    assertCond(
      failures,
      (viralSum?.s ?? 0) >= 50_000,
      `Expected viral top-10 comments >= 50k, got ${viralSum?.s}`,
    );
    assertCond(failures, topSummaries.results.length === 20, "Expected 20 summary rows");
    assertCond(
      failures,
      notif.rows.length === 3,
      `Expected 3 notification rows, got ${notif.rows.length}`,
    );
    assertCond(
      failures,
      stats.rtts === 4,
      `Expected 4 RTTs total (1 notif batch), got ${stats.rtts}`,
    );

    results.push({
      name: "v_comment_entry_summaries & notif batch",
      category: "social",
      planOk,
      planSummary: "CO-ROUTINE agg + covering COUNT(DISTINCT)",
      rtts: stats.rtts,
      queries: stats.queries,
      wireBytes: stats.wireBytes,
      latencyMs,
      passed: failures.length === 0,
      failures,
      notes: `distinctEntries=${distinctRow?.total}, top10Viral=${viralSum?.s}, notifBatch=1RTT`,
    });
  }

  // 4. Friends /friends expression index, append rank_key, health cron, avatar covering seek
  {
    const failures: string[] = [];
    const listSql = `SELECT id, name FROM friends WHERE status = 'approved' ORDER BY ${FRIENDS_ORDER_BY} LIMIT 100`;
    const healthSql =
      "SELECT id, site_url FROM friends WHERE status = 'approved' ORDER BY last_checked_at ASC LIMIT 20";
    const avatarSql =
      "SELECT DISTINCT avatar_url FROM friends WHERE avatar_url != '' AND avatar_url IN (?, ?)";

    const listPlan = explainPlan(db, listSql).join(" | ");
    const appendPlan = explainPlan(db, NEXT_APPEND_RANK_KEY_SQL).join(" | ");
    const healthPlan = explainPlan(db, healthSql).join(" | ");
    const avatarPlan = explainPlan(db, avatarSql, [
      "/blob/uploads/asset-1.webp",
      "/blob/uploads/asset-2.webp",
    ]).join(" | ");
    const planOk =
      listPlan.includes("friends_status_display_order_idx") &&
      !listPlan.includes("TEMP B-TREE") &&
      appendPlan.includes("friends_rank_key_nonempty_idx") &&
      !appendPlan.includes("TEMP B-TREE") &&
      healthPlan.includes("COVERING INDEX friends_status_health_idx") &&
      !healthPlan.includes("TEMP B-TREE") &&
      avatarPlan.includes("COVERING INDEX friends_avatar_url_idx");
    assertCond(
      failures,
      planOk,
      `Friends plan fail: list=${listPlan}; append=${appendPlan}; health=${healthPlan}; avatar=${avatarPlan}`,
    );

    ctx.resetStats();
    const start = performance.now();
    const listRes = await d1.prepare(listSql).all<{ id: number }>();
    const appendRow = await d1.prepare(NEXT_APPEND_RANK_KEY_SQL).first<{ rank_key: string }>();
    const healthRes = await d1.prepare(healthSql).all<{ id: number }>();
    const avatarRes = await d1
      .prepare(avatarSql)
      .bind("/blob/uploads/asset-1.webp", "/blob/uploads/asset-2.webp")
      .all<{ avatar_url: string }>();
    const latencyMs = performance.now() - start;
    assertCond(failures, listRes.results.length === 100, "Expected 100 friends");
    assertCond(failures, Boolean(appendRow?.rank_key), "Expected non-empty append rank_key");
    assertCond(failures, healthRes.results.length === 20, "Expected 20 health check rows");
    assertCond(failures, avatarRes.results.length === 2, "Expected 2 matching avatars");

    results.push({
      name: "Friends list, rank_key, health & avatar",
      category: "social",
      planOk,
      planSummary: "expr + covering + partial idx, 0 temp B-tree",
      rtts: stats.rtts,
      queries: stats.queries,
      wireBytes: stats.wireBytes,
      latencyMs,
      passed: failures.length === 0,
      failures,
      notes: `list=${listRes.results.length}, lastRank=${appendRow?.rank_key}`,
    });
  }

  // 5. reorderFriend 3-row PK seek
  {
    const failures: string[] = [];
    ctx.resetStats();
    const start = performance.now();
    const res = await reorderFriend(d1, { id: 5, beforeId: 1, afterId: 2 });
    const latencyMs = performance.now() - start;
    const usedPkSeek = stats.sqlLog.some((s) => s.includes("WHERE id IN (?, ?, ?)"));
    const avoidedFullScan = !stats.sqlLog.some((s) => s.includes("ORDER BY (rank_key = '')"));
    assertCond(failures, res.ok && !res.rebalanced, "Expected fast-path non-rebalanced reorder");
    assertCond(failures, usedPkSeek && avoidedFullScan, "Expected 3-row PK seek fast path");

    results.push({
      name: "Friends reorderFriend (3-row PK seek)",
      category: "social",
      planOk: usedPkSeek && avoidedFullScan,
      planSummary: "WHERE id IN (?, ?, ?)",
      rtts: stats.rtts,
      queries: stats.queries,
      wireBytes: stats.wireBytes,
      latencyMs,
      passed: failures.length === 0,
      failures,
      notes: `rebalanced=${res.rebalanced}, newRank=${res.rankKey}`,
    });
  }

  // 6. Moments author_id FK seek & Importer keyset export
  {
    const failures: string[] = [];
    const authorSql = "SELECT id FROM moments WHERE author_id = ?";
    const keysetSql =
      "SELECT id, author_id, content_md FROM moments WHERE id > ? ORDER BY id ASC LIMIT 200";
    const trOrderSql =
      "SELECT id, entry_id, locale, title FROM entry_translations WHERE entry_id IN (?, ?, ?) ORDER BY entry_id ASC, sort_order ASC, id ASC";
    const authorPlan = explainPlan(db, authorSql, [1]).join(" | ");
    const keysetPlan = explainPlan(db, keysetSql, [5000]).join(" | ");
    const trPlan = explainPlan(db, trOrderSql, [1, 2, 3]).join(" | ");
    const planOk =
      authorPlan.includes("moments_author_id_idx") &&
      keysetPlan.includes("INTEGER PRIMARY KEY (rowid>?)") &&
      !keysetPlan.includes("TEMP B-TREE") &&
      trPlan.includes("entry_translations_entry_order_idx") &&
      !trPlan.includes("TEMP B-TREE");
    assertCond(
      failures,
      planOk,
      `Moments/Importer plan fail: author=${authorPlan}; keyset=${keysetPlan}; tr=${trPlan}`,
    );

    ctx.resetStats();
    const start = performance.now();
    const a = await d1.prepare(authorSql).bind(1).all<{ id: number }>();
    const m = await d1.prepare(keysetSql).bind(5000).all<{ id: number }>();
    const tr = await d1.prepare(trOrderSql).bind(1, 2, 3).all<{ id: number }>();
    const latencyMs = performance.now() - start;
    assertCond(failures, m.results.length === 200, "Expected 200 keyset moments");
    assertCond(
      failures,
      tr.results.length === 12,
      `Expected 12 translation rows (3x4), got ${tr.results.length}`,
    );

    results.push({
      name: "Moments FK seek & importer keyset export",
      category: "social",
      planOk,
      planSummary: "moments_author_id_idx + rowid>?, 0 temp B-tree",
      rtts: stats.rtts,
      queries: stats.queries,
      wireBytes: stats.wireBytes,
      latencyMs,
      passed: failures.length === 0,
      failures,
      notes: `authorMoments=${a.results.length}, exported=${m.results.length}`,
    });
  }

  return results;
}
