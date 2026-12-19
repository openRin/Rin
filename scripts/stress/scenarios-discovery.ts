/// <reference types="bun" />
import {
  fetchEntryPageFast,
  fetchPublishedEntriesBatchFast,
  PUBLIC_ENTRY_LISTED_SQL,
} from "@openrin/blog-core/fast-reader";
import { SETTING_KEYS } from "@openrin/core";
import { categoriesEntriesContributor } from "../../plugins/categories/src/server/contributors.ts";
import { searchEntriesFast } from "../../plugins/search/src/server/fast-search.ts";
import { tagsEntriesContributor } from "../../plugins/tags/src/server/contributors.ts";
import { assertCond, explainPlan, type ScenarioResult, type StressContext } from "./harness.ts";
import {
  SEARCH_CJK_TOKEN,
  SEARCH_LEAK_SENTINEL,
  SEARCH_WILDCARD_TOKEN,
} from "./seed-data-content.ts";

const GATED_TAGS_CLOUD_SQL =
  `WITH cfg AS (SELECT json_extract(value_json, '$.defaultLocale') AS default_loc, ` +
  `json_extract(value_json, '$.enabledLocales[0]') AS first_loc, ` +
  `json_extract(value_json, '$.showUntranslatedInList') AS show_untranslated ` +
  `FROM site_settings WHERE key = ? LIMIT 1), ` +
  `eff AS (SELECT CASE WHEN COALESCE((SELECT show_untranslated FROM cfg), 0) = 0 ` +
  `AND COALESCE((SELECT default_loc FROM cfg), (SELECT first_loc FROM cfg), 'zh-CN') != ? ` +
  `THEN ? ELSE NULL END AS strict_locale) ` +
  `SELECT tg.id, tg.slug, tg.name, COUNT(et.entry_id) AS count ` +
  `FROM tags tg INNER JOIN entry_tags et ON et.tag_id = tg.id INNER JOIN entries e ON e.id = et.entry_id ` +
  `WHERE e.type = 'post' AND ${PUBLIC_ENTRY_LISTED_SQL} ` +
  `AND EXISTS (SELECT 1 FROM entry_translations t WHERE t.entry_id = e.id AND ` +
  `((SELECT strict_locale FROM eff) IS NULL OR t.locale = (SELECT strict_locale FROM eff))) ` +
  `GROUP BY tg.id, tg.slug, tg.name ORDER BY count DESC, tg.name ASC`;

export async function runDiscoveryScenarios(ctx: StressContext): Promise<ScenarioResult[]> {
  const results: ScenarioResult[] = [];
  const { db, d1, stats } = ctx;

  // 1. Home/Archive feed (page 1 + deep offset)
  {
    const failures: string[] = [];
    const plan = explainPlan(
      db,
      `SELECT e.id, e.slug FROM entries e WHERE e.type = ? AND ${PUBLIC_ENTRY_LISTED_SQL} ORDER BY e.pinned DESC, e.pinned_at DESC, e.published_at DESC, e.id DESC LIMIT 10 OFFSET 5000`,
      ["post"],
    );
    const planJoined = plan.join(" | ");
    const planOk =
      planJoined.includes("entries_public_feed_idx") && !planJoined.includes("USE TEMP B-TREE");
    assertCond(failures, planOk, `Unexpected feed plan: ${planJoined}`);

    ctx.resetStats();
    const start = performance.now();
    const p1 = await fetchPublishedEntriesBatchFast(d1, {
      type: "post",
      contributors: [tagsEntriesContributor, categoriesEntriesContributor],
      pagination: { limit: 10, offset: 0, locale: "zh-CN" },
    });
    const pDeep = await fetchPublishedEntriesBatchFast(d1, {
      type: "post",
      contributors: [tagsEntriesContributor, categoriesEntriesContributor],
      pagination: { limit: 10, offset: 5000, locale: "zh-CN" },
    });
    const latencyMs = performance.now() - start;
    const mapped1 = p1.mapEntries("zh-CN");
    const mappedDeep = pDeep.mapEntries("zh-CN");
    assertCond(failures, stats.rtts === 2, `Expected 2 RTTs (1 per page), got ${stats.rtts}`);
    assertCond(
      failures,
      mapped1.items.length === 10,
      `Expected 10 page-1 items, got ${mapped1.items.length}`,
    );
    assertCond(
      failures,
      mappedDeep.items.length === 10,
      `Expected 10 deep-offset items, got ${mappedDeep.items.length}`,
    );
    assertCond(failures, mapped1.items[0]?.pinned === true, "Expected pinned post first on page 1");
    assertCond(failures, latencyMs < 1500, `Feed latency too high: ${latencyMs.toFixed(1)} ms`);

    results.push({
      name: "Home/Archive feed (page 1 + offset 5000)",
      category: "discovery",
      planOk,
      planSummary: "entries_public_feed_idx, 0 temp B-tree",
      rtts: stats.rtts,
      queries: stats.queries,
      wireBytes: stats.wireBytes,
      latencyMs,
      passed: failures.length === 0,
      failures,
      notes: `total=${mapped1.total}, pinnedFirst=${mapped1.items[0]?.slug}`,
    });
  }

  // 2. Entry detail (4-locale payload bound check)
  {
    const failures: string[] = [];
    ctx.resetStats();
    const start = performance.now();
    const batch = await fetchEntryPageFast(d1, "viral-post-1", undefined, {
      type: "post",
      locale: "en",
      includeContentMd: false,
    });
    const latencyMs = performance.now() - start;
    const built = batch.buildEntry("en");
    assertCond(failures, Boolean(built?.entry), "viral-post-1 not found");
    assertCond(failures, built?.entry.availableLocales.length === 4, "Expected 4 availableLocales");
    assertCond(
      failures,
      Boolean(built?.entry.renderedHtml.includes('data-loc="en"')),
      "Expected active 'en' rendered HTML",
    );
    assertCond(
      failures,
      stats.wireBytes < 120_000,
      `4-locale payload leaked heavy HTML: ${(stats.wireBytes / 1024).toFixed(1)} KB >= 120 KB`,
    );
    assertCond(failures, stats.rtts <= 2, `Expected <=2 RTTs, got ${stats.rtts}`);

    results.push({
      name: "Entry detail (4-locale payload bound)",
      category: "discovery",
      planOk: true,
      planSummary: "entries_slug_unique + gated HTML",
      rtts: stats.rtts,
      queries: stats.queries,
      wireBytes: stats.wireBytes,
      latencyMs,
      passed: failures.length === 0,
      failures,
      notes: `locales=${built?.entry.availableLocales.length}, htmlLen=${built?.entry.renderedHtml.length ?? 0}`,
    });
  }

  // 3. Tag detail (mega-tag + normal tag)
  {
    const failures: string[] = [];
    const tagDetailSql = `SELECT e.id FROM entries e WHERE e.type = ? AND ${PUBLIC_ENTRY_LISTED_SQL} AND e.id IN (SELECT et.entry_id FROM tags tg INNER JOIN entry_tags et ON et.tag_id = tg.id WHERE tg.slug = ?) ORDER BY e.pinned DESC, e.pinned_at DESC, e.published_at DESC, e.id DESC LIMIT 10`;
    const tagDetailIndexedSql = tagDetailSql.replace(
      "FROM entries e",
      "FROM entries e INDEXED BY entries_public_feed_idx",
    );
    const megaPlan = explainPlan(db, tagDetailSql, ["post", "mega-tag-1"]).join(" | ");
    const sparsePlan = explainPlan(db, tagDetailSql, ["post", "tag-120"]).join(" | ");

    // Sparse tag must seek via tags_slug_unique + entry_tags_tag_idx + rowid=? without scanning entries
    const sparsePlanOk =
      sparsePlan.includes("tags_slug_unique") &&
      sparsePlan.includes("entry_tags_tag_idx") &&
      sparsePlan.includes("INTEGER PRIMARY KEY (rowid=?)") &&
      !/\bSCAN e\b/.test(sparsePlan);
    // Mega-tag must not full-scan entries table (planner may use rowid=? + TEMP B-TREE without STAT4)
    const megaNoFullScan = !/\bSCAN e\b/.test(megaPlan);
    const megaUsesTempSort = megaPlan.includes("USE TEMP B-TREE FOR ORDER BY");
    const planOk = sparsePlanOk && megaNoFullScan;
    assertCond(failures, sparsePlanOk, `Unexpected sparse tag plan: ${sparsePlan}`);
    assertCond(failures, megaNoFullScan, `Mega-tag performed full SCAN e: ${megaPlan}`);

    ctx.resetStats();
    const megaStart = performance.now();
    const megaRows = await d1
      .prepare(tagDetailSql)
      .bind("post", "mega-tag-1")
      .all<{ id: number }>();
    const megaMs = performance.now() - megaStart;

    const normalStart = performance.now();
    const normalRows = await d1.prepare(tagDetailSql).bind("post", "tag-120").all<{ id: number }>();
    const normalMs = performance.now() - normalStart;
    const latencyMs = megaMs + normalMs;

    // Compare diagnostic timing with INDEXED BY entries_public_feed_idx (without counting in RTTs)
    const idxStart = performance.now();
    const idxStmt = db.prepare(tagDetailIndexedSql);
    try {
      idxStmt.all("post", "mega-tag-1");
    } finally {
      idxStmt.finalize();
    }
    const idxMegaMs = performance.now() - idxStart;

    assertCond(
      failures,
      megaRows.results.length === 10,
      `Expected 10 mega-tag rows, got ${megaRows.results.length}`,
    );
    assertCond(failures, stats.rtts === 2, `Expected 2 RTTs, got ${stats.rtts}`);
    assertCond(
      failures,
      normalMs < 5,
      `Sparse tag latency too high: ${normalMs.toFixed(2)} ms (>= 5 ms)`,
    );
    assertCond(
      failures,
      megaMs < 25,
      `Mega-tag latency too high: ${megaMs.toFixed(2)} ms (>= 25 ms)`,
    );

    const tradeOffNote = megaUsesTempSort
      ? "trade-off: mega-tag uses USE TEMP B-TREE FOR ORDER BY (no STAT4) to keep sparse tags fast"
      : "mega-tag avoided USE TEMP B-TREE FOR ORDER BY";
    results.push({
      name: "Tag detail (mega-tag + normal tag)",
      category: "discovery",
      planOk,
      planSummary: "tags_slug_unique + entry_tags_tag_idx + rowid=? (no SCAN e)",
      rtts: stats.rtts,
      queries: stats.queries,
      wireBytes: stats.wireBytes,
      latencyMs,
      passed: failures.length === 0,
      failures,
      notes: `mega=${megaRows.results.length} (${megaMs.toFixed(2)}ms, indexedBy=${idxMegaMs.toFixed(2)}ms), normal=${normalRows.results.length} (${normalMs.toFixed(2)}ms); ${tradeOffNote}`,
    });
  }

  // 4. Tags cloud (WITH cfg 1-query check)
  {
    const failures: string[] = [];
    ctx.resetStats();
    const start = performance.now();
    const res = await d1
      .prepare(GATED_TAGS_CLOUD_SQL)
      .bind(SETTING_KEYS.I18N_CONFIG, "en", "en")
      .all<{ id: number; slug: string; count: number }>();
    const latencyMs = performance.now() - start;
    const orphanHits = res.results.filter((r) => r.slug.startsWith("orphan-tag-"));
    assertCond(
      failures,
      orphanHits.length === 0,
      `Orphan tags leaked into cloud: ${orphanHits.length}`,
    );
    assertCond(
      failures,
      stats.rtts === 1 && stats.queries === 1,
      `Expected 1 RTT/1 query, got ${stats.rtts}/${stats.queries}`,
    );
    assertCond(
      failures,
      latencyMs < 3000,
      `Tags cloud latency too high: ${latencyMs.toFixed(1)} ms`,
    );

    results.push({
      name: "Tags cloud (WITH cfg 1-query)",
      category: "discovery",
      planOk: true,
      planSummary: "WITH cfg CTE single-query",
      rtts: stats.rtts,
      queries: stats.queries,
      wireBytes: stats.wireBytes,
      latencyMs,
      passed: failures.length === 0,
      failures,
      notes: `tagsReturned=${res.results.length}, orphans=0`,
    });
  }

  // 5. Category tree & detail + counts + delete lookup
  {
    const failures: string[] = [];
    const detailSql = `SELECT e.id FROM entries e WHERE e.type = ? AND e.category_id = ? AND ${PUBLIC_ENTRY_LISTED_SQL} ORDER BY e.pinned DESC, e.pinned_at DESC, e.published_at DESC, e.id DESC LIMIT 10`;
    const countSql = `SELECT e.category_id, COUNT(e.id) AS count FROM entries e WHERE e.category_id IS NOT NULL AND e.type = 'post' AND ${PUBLIC_ENTRY_LISTED_SQL} GROUP BY e.category_id`;
    const delSql = "UPDATE entries SET category_id = NULL WHERE category_id = ?";

    const detailPlan = explainPlan(db, detailSql, ["post", 1]).join(" | ");
    const countPlan = explainPlan(db, countSql).join(" | ");
    const delPlan = explainPlan(db, delSql, [1]).join(" | ");
    const planOk =
      detailPlan.includes("entries_category_public_feed_idx") &&
      !detailPlan.includes("USE TEMP B-TREE") &&
      countPlan.includes("entries_category_public_feed_idx") &&
      !countPlan.includes("USE TEMP B-TREE") &&
      delPlan.includes("entries_category_lookup_idx");
    assertCond(
      failures,
      planOk,
      `Category plan fail: detail=${detailPlan}; count=${countPlan}; del=${delPlan}`,
    );

    ctx.resetStats();
    const start = performance.now();
    const detail = await d1.prepare(detailSql).bind("post", 1).all<{ id: number }>();
    const counts = await d1.prepare(countSql).all<{ category_id: number; count: number }>();
    const latencyMs = performance.now() - start;
    assertCond(failures, detail.results.length === 10, `Expected 10 category detail rows`);
    assertCond(failures, counts.results.length > 0, "Expected non-empty category counts");

    results.push({
      name: "Category detail & counts",
      category: "discovery",
      planOk,
      planSummary: "entries_category_public_feed_idx + lookup",
      rtts: stats.rtts,
      queries: stats.queries,
      wireBytes: stats.wireBytes,
      latencyMs,
      passed: failures.length === 0,
      failures,
      notes: `categoriesWithPosts=${counts.results.length}`,
    });
  }

  // 6. Sitemap covering scan
  {
    const failures: string[] = [];
    const sitemapSql = `SELECT e.id, e.slug, (SELECT GROUP_CONCAT(t.locale) FROM (SELECT locale FROM entry_translations WHERE entry_id = e.id ORDER BY sort_order ASC, id ASC) t) AS locales_csv FROM entries e WHERE e.type = 'post' AND ${PUBLIC_ENTRY_LISTED_SQL} ORDER BY e.pinned DESC, e.pinned_at DESC, e.published_at DESC, e.id DESC LIMIT 500`;
    const plan = explainPlan(db, sitemapSql).join(" | ");
    const planOk =
      plan.includes("entries_public_feed_idx") &&
      plan.includes("COVERING INDEX entry_translations_entry_order_idx") &&
      !plan.includes("USE TEMP B-TREE");
    assertCond(failures, planOk, `Sitemap plan fail: ${plan}`);

    ctx.resetStats();
    const start = performance.now();
    const res = await d1
      .prepare(sitemapSql)
      .all<{ id: number; slug: string; locales_csv: string }>();
    const latencyMs = performance.now() - start;
    assertCond(
      failures,
      res.results.length === 500,
      `Expected 500 sitemap posts, got ${res.results.length}`,
    );

    results.push({
      name: "Sitemap covering scan (500 posts)",
      category: "discovery",
      planOk,
      planSummary: "entries_public_feed_idx + COVERING tr",
      rtts: stats.rtts,
      queries: stats.queries,
      wireBytes: stats.wireBytes,
      latencyMs,
      passed: failures.length === 0,
      failures,
      notes: `rows=${res.results.length}`,
    });
  }

  // 7. Search FTS5 + CJK fallback + wildcard + zero password/scheduled leaks
  {
    const failures: string[] = [];
    ctx.resetStats();
    const start = performance.now();
    const ftsHits = await searchEntriesFast(d1, "Cloudflare D1", undefined, 20);
    const cjkHits = await searchEntriesFast(d1, SEARCH_CJK_TOKEN, undefined, 20);
    const wildcardHits = await searchEntriesFast(d1, SEARCH_WILDCARD_TOKEN, undefined, 20);
    const leakHits = await searchEntriesFast(d1, SEARCH_LEAK_SENTINEL, undefined, 20);
    const latencyMs = performance.now() - start;

    assertCond(failures, ftsHits.length > 0, "Expected FTS5 hits for 'Cloudflare D1'");
    assertCond(failures, cjkHits.length > 0, `Expected CJK hits for '${SEARCH_CJK_TOKEN}'`);
    assertCond(
      failures,
      wildcardHits.length > 0,
      `Expected wildcard hits for '${SEARCH_WILDCARD_TOKEN}'`,
    );
    assertCond(
      failures,
      leakHits.length === 0,
      `SECURITY LEAK: ${leakHits.length} password/scheduled hits leaked!`,
    );
    assertCond(failures, latencyMs < 3000, `Search latency too high: ${latencyMs.toFixed(1)} ms`);

    results.push({
      name: "Search FTS5 + CJK + wildcard + leak guard",
      category: "discovery",
      planOk: true,
      planSummary: "FTS5 + LIKE fallback",
      rtts: stats.rtts,
      queries: stats.queries,
      wireBytes: stats.wireBytes,
      latencyMs,
      passed: failures.length === 0,
      failures,
      notes: `fts=${ftsHits.length}, cjk=${cjkHits.length}, wc=${wildcardHits.length}, leaks=${leakHits.length}`,
    });
  }

  // 8. Admin entries list (unfiltered & filtered)
  {
    const failures: string[] = [];
    const allSql =
      "SELECT e.id FROM entries e ORDER BY e.pinned DESC, e.pinned_at DESC, e.updated_at DESC, e.id DESC LIMIT 20 OFFSET 0";
    const filtSql =
      "SELECT e.id FROM entries e WHERE e.type = ? AND e.status = ? ORDER BY e.pinned DESC, e.pinned_at DESC, e.updated_at DESC, e.id DESC LIMIT 20 OFFSET 0";
    const allPlan = explainPlan(db, allSql).join(" | ");
    const filtPlan = explainPlan(db, filtSql, ["post", "published"]).join(" | ");
    const planOk =
      allPlan.includes("entries_admin_order_idx") &&
      !allPlan.includes("USE TEMP B-TREE") &&
      filtPlan.includes("entries_admin_type_status_order_idx") &&
      !filtPlan.includes("USE TEMP B-TREE");
    assertCond(failures, planOk, `Admin list plan fail: all=${allPlan}; filt=${filtPlan}`);

    ctx.resetStats();
    const start = performance.now();
    const rAll = await d1.prepare(allSql).all<{ id: number }>();
    const rFilt = await d1.prepare(filtSql).bind("post", "published").all<{ id: number }>();
    const latencyMs = performance.now() - start;
    assertCond(
      failures,
      rAll.results.length === 20 && rFilt.results.length === 20,
      "Expected 20 rows each",
    );

    results.push({
      name: "Admin entries list (all & filtered)",
      category: "discovery",
      planOk,
      planSummary: "entries_admin_*_order_idx, 0 temp B-tree",
      rtts: stats.rtts,
      queries: stats.queries,
      wireBytes: stats.wireBytes,
      latencyMs,
      passed: failures.length === 0,
      failures,
      notes: `all=${rAll.results.length}, filtered=${rFilt.results.length}`,
    });
  }

  // 9. Unfiltered entry revisions (hot entry with 320 revisions)
  {
    const failures: string[] = [];
    const revSql =
      "SELECT r.id FROM entry_revisions r LEFT JOIN users u ON r.author_id = u.id WHERE r.entry_id = ? ORDER BY r.created_at DESC, r.id DESC LIMIT 100";
    const plan = explainPlan(db, revSql, [1]).join(" | ");
    const planOk =
      plan.includes("idx_entry_revisions_entry_created") && !plan.includes("USE TEMP B-TREE");
    assertCond(failures, planOk, `Revisions plan fail: ${plan}`);

    ctx.resetStats();
    const start = performance.now();
    const r = await d1.prepare(revSql).bind(1).all<{ id: number }>();
    const latencyMs = performance.now() - start;
    assertCond(
      failures,
      r.results.length === 100,
      `Expected 100 revisions, got ${r.results.length}`,
    );

    results.push({
      name: "Unfiltered entry revisions (hot entry)",
      category: "discovery",
      planOk,
      planSummary: "idx_entry_revisions_entry_created, 0 temp B-tree",
      rtts: stats.rtts,
      queries: stats.queries,
      wireBytes: stats.wireBytes,
      latencyMs,
      passed: failures.length === 0,
      failures,
      notes: `rows=${r.results.length}`,
    });
  }

  // 10. entries_fts rowid seek + v_public_listed_entries correctness
  {
    const failures: string[] = [];
    const ftsSeekPlan = explainPlan(db, "UPDATE entries_fts SET plain_text = ? WHERE rowid = ?", [
      "probe",
      1,
    ]).join(" | ");
    const planOk = ftsSeekPlan.includes("VIRTUAL TABLE INDEX 0:=");
    assertCond(failures, planOk, `FTS rowid seek plan fail: ${ftsSeekPlan}`);

    ctx.resetStats();
    const start = performance.now();
    const row = await d1
      .prepare("SELECT COUNT(*) AS cnt FROM v_public_listed_entries")
      .first<{ cnt: number }>();
    const badRows = await d1
      .prepare(
        "SELECT COUNT(*) AS cnt FROM v_public_listed_entries WHERE status != 'published' OR listed != 1 OR published_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
      )
      .first<{ cnt: number }>();
    const latencyMs = performance.now() - start;
    // 14,000 listed posts + 200 password-protected (still published & listed) + 500 static pages = 14,700
    assertCond(
      failures,
      row?.cnt === 14_700,
      `Expected 14,700 v_public_listed_entries, got ${row?.cnt}`,
    );
    assertCond(failures, badRows?.cnt === 0, `View leaked non-public rows: ${badRows?.cnt}`);

    results.push({
      name: "entries_fts rowid seek & v_public_listed_entries",
      category: "discovery",
      planOk,
      planSummary: "VIRTUAL TABLE INDEX 0:=",
      rtts: stats.rtts,
      queries: stats.queries,
      wireBytes: stats.wireBytes,
      latencyMs,
      passed: failures.length === 0,
      failures,
      notes: `publicListed=${row?.cnt}, leaked=${badRows?.cnt}`,
    });
  }

  return results;
}
