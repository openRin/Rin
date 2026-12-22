import { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  createFieldTraceProxy,
  createWriteProvenanceTracker,
  lookupAffectedPages,
  recordReadForStatement,
  recordSettingDiffTags,
  recordWriteForStatement,
  registerSettingProvenance,
  registerTableProvenance,
  replacePageInputDeps,
  resetProvenanceRegistry,
  traceJsonSettingRead,
  wrapD1ForReadTrace,
  wrapD1ForWriteTrace,
} from "@openrin/server/input-provenance";
import { createSqliteD1Mock } from "./d1-mock.ts";

function setupDb() {
  const sqlite = new Database(":memory:");
  for (const file of [
    "0000_init.sql",
    "0001_moment_translations.sql",
    "0002_entry_translation_order.sql",
    "0003_analytics_timeseries.sql",
    "0004_default_show_untranslated.sql",
    "0005_media_variants.sql",
    "0006_plugin_storage.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, `../../migrations/${file}`), "utf8"));
  }
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS page_input_deps (
      tag TEXT NOT NULL,
      path TEXT NOT NULL,
      PRIMARY KEY (tag, path)
    );
    CREATE INDEX IF NOT EXISTS idx_page_input_deps_path ON page_input_deps (path);
    CREATE TABLE IF NOT EXISTS notification_channels (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE IF NOT EXISTS plugin_custom_items (id INTEGER PRIMARY KEY, title TEXT);
  `);
  return { sqlite, db: createSqliteD1Mock(sqlite) };
}

function registerBlogProvenanceRules() {
  registerTableProvenance({
    table: "entries",
    entityIdColumns: ["entry_id", "id"],
    entityTagPrefix: "entry",
    slugLookupRowIdColumns: ["entry_id", "id"],
    listTag: "entries:list",
    structuralColumns: ["slug", "status", "type", "listed", "published_at", "locale"],
    listVisibleColumns: [
      "slug",
      "status",
      "type",
      "listed",
      "published_at",
      "locale",
      "title",
      "summary",
      "pinned",
      "pinned_at",
      "cover_image",
      "cover_image_variants",
      "category_id",
      "password_hash",
      "sort_order",
    ],
    structural: true,
    structuralTag: "entries",
  });
  registerTableProvenance({
    table: "entry_translations",
    entityIdColumns: ["entry_id", "id"],
    entityTagPrefix: "entry",
    slugLookupRowIdColumns: ["entry_id", "id"],
    listTag: "entries:list",
    structuralColumns: ["slug", "status", "type", "listed", "published_at", "locale"],
    listVisibleColumns: ["title", "summary"],
    structural: true,
    structuralTag: "entries",
  });
  registerTableProvenance({
    table: "entry_embeds",
    entityIdColumns: ["entry_id"],
    entityTagPrefix: "entry",
  });
  registerTableProvenance({
    table: "comments",
    entityIdColumns: ["entry_id"],
    entityTagPrefix: "comments:entry",
    publicColumns: ["status", "content", "content_html", "author_name", "entry_id"],
    insertRequireColumn: "status",
    insertRequireValue: "approved",
  });
  registerTableProvenance({ table: "tags", structural: true });
  registerTableProvenance({ table: "entry_tags", structural: true });
  registerTableProvenance({ table: "categories", structural: true });
  registerTableProvenance({ table: "moments", structural: true });
  registerTableProvenance({ table: "friends", structural: true });
  registerTableProvenance({ table: "entry_stats", ignore: true, privateFallback: true });
  registerTableProvenance({ tablePrefix: "analytics_", ignore: true, privateFallback: true });
  registerSettingProvenance({ key: "entries.config", structural: true });
}

describe("end-to-end static page input provenance & reverse index", () => {
  beforeEach(() => {
    resetProvenanceRegistry();
    registerBlogProvenanceRules();
  });
  test("notification channel edit matches zero rendered pages", async () => {
    const { db } = setupDb();
    await replacePageInputDeps(db, [
      { path: "/", tags: ["site:siteName", "entries:list"] },
      { path: "/post/hello", tags: ["site:siteName", "entry:1"] },
    ]);

    const tracker = createWriteProvenanceTracker();
    const wdb = wrapD1ForWriteTrace(db, tracker);
    await wdb.prepare("INSERT INTO notification_channels (name) VALUES (?)").bind("Mail").run();

    const hit = await lookupAffectedPages(db, [...tracker.mutatedTags]);
    expect(hit).toEqual({ paths: [], overflow: false, hasIndex: true });
    expect(tracker.structuralTables.size).toBe(0);
  });

  test("comments.config field-level tracing rebuilds only comment pages on Gravatar edits and 0 pages on cooldown", async () => {
    const { db } = setupDb();
    const postDeps = new Set<string>(["site:siteName", "entry:42", "setting:comments.config"]);
    const cfg = traceJsonSettingRead(
      "comments.config",
      {
        gravatarEnabled: true,
        gravatarBaseUrl: "https://gravatar.com/avatar/",
        cooldownSeconds: 20,
      },
      postDeps,
    );
    // Simulate comment avatar rendering reading only gravatar fields
    void cfg.gravatarEnabled;
    void cfg.gravatarBaseUrl;

    await replacePageInputDeps(db, [
      { path: "/post/with-comments", tags: [...postDeps] },
      { path: "/about", tags: ["site:siteName", "entry:1"] },
      { path: "/", tags: ["site:siteName", "entries:list"] },
    ]);

    const cooldownTracker = createWriteProvenanceTracker();
    recordSettingDiffTags(
      "comments.config",
      JSON.stringify({
        gravatarEnabled: true,
        gravatarBaseUrl: "https://gravatar.com/avatar/",
        cooldownSeconds: 20,
      }),
      {
        gravatarEnabled: true,
        gravatarBaseUrl: "https://gravatar.com/avatar/",
        cooldownSeconds: 60,
      },
      false,
      cooldownTracker,
    );
    expect(await lookupAffectedPages(db, [...cooldownTracker.mutatedTags])).toEqual({
      paths: [],
      overflow: false,
      hasIndex: true,
    });

    const gravatarTracker = createWriteProvenanceTracker();
    recordSettingDiffTags(
      "comments.config",
      JSON.stringify({
        gravatarEnabled: true,
        gravatarBaseUrl: "https://gravatar.com/avatar/",
        cooldownSeconds: 20,
      }),
      {
        gravatarEnabled: true,
        gravatarBaseUrl: "https://cravatar.cn/avatar/",
        cooldownSeconds: 20,
      },
      false,
      gravatarTracker,
    );
    expect(await lookupAffectedPages(db, [...gravatarTracker.mutatedTags])).toEqual({
      paths: ["/post/with-comments"],
      overflow: false,
      hasIndex: true,
    });
  });

  test("body-only entry edit rebuilds only that post; publishing new post flags structural discovery", async () => {
    const { db } = setupDb();
    await replacePageInputDeps(db, [
      { path: "/", tags: ["site:siteName", "entries:list"] },
      { path: "/post/a", tags: ["site:siteName", "entry:10"] },
      { path: "/post/b", tags: ["site:siteName", "entry:11"] },
    ]);

    const bodyTracker = createWriteProvenanceTracker();
    recordWriteForStatement(
      "UPDATE entry_translations SET content_md = ?, rendered_html = ?, updated_at = ? WHERE entry_id = ? AND locale = ?",
      ["fixed typo", "<p>fixed typo</p>", "now", 10, "zh-CN"],
      [],
      bodyTracker,
    );
    expect(bodyTracker.structuralTables.size).toBe(0);
    expect(await lookupAffectedPages(db, [...bodyTracker.mutatedTags])).toEqual({
      paths: ["/post/a"],
      overflow: false,
      hasIndex: true,
    });

    const publishTracker = createWriteProvenanceTracker();
    recordWriteForStatement(
      "INSERT INTO entries (id, slug, type, status) VALUES (?, ?, ?, ?)",
      [99, "brand-new", "post", "published"],
      [],
      publishTracker,
    );
    expect(publishTracker.structuralTables.has("entries")).toBe(true);
    expect(publishTracker.mutatedTags.has("entries:list")).toBe(true);
  });

  test("custom community plugin table writes automatically invalidate only pages that read it", async () => {
    const { db } = setupDb();
    const deps = new Set<string>();
    const rdb = wrapD1ForReadTrace(db, deps);
    await rdb.prepare("SELECT id, title FROM plugin_custom_items").all();
    const siteProxy = createFieldTraceProxy({ siteName: "Rin" }, "site", deps);
    void siteProxy.siteName;

    await replacePageInputDeps(db, [
      { path: "/plugin-view", tags: [...deps] },
      { path: "/", tags: ["site:siteName", "entries:list"] },
    ]);

    const tracker = createWriteProvenanceTracker();
    const wdb = wrapD1ForWriteTrace(db, tracker);
    await wdb.prepare("INSERT INTO plugin_custom_items (title) VALUES (?)").bind("new item").run();

    expect(await lookupAffectedPages(db, [...tracker.mutatedTags])).toEqual({
      paths: ["/plugin-view"],
      overflow: false,
      hasIndex: true,
    });
  });

  test("read tracer handles siteFooter isolation for meta routes", () => {
    const metaDeps = new Set<string>();
    const htmlDeps = new Set<string>();
    const metaSite = createFieldTraceProxy({ siteName: "Rin", siteFooter: "©" }, "site", metaDeps);
    const htmlSite = createFieldTraceProxy({ siteName: "Rin", siteFooter: "©" }, "site", htmlDeps);
    void metaSite.siteName;
    void htmlSite.siteName;
    void htmlSite.siteFooter;
    recordReadForStatement("SELECT id FROM entries WHERE status = 'published'", [], [], metaDeps);

    expect(metaDeps.has("site:siteFooter")).toBe(false);
    expect(htmlDeps.has("site:siteFooter")).toBe(true);
  });

  test("analytics visit writes and entry_stats reads never record page deps or trigger mirror sync", async () => {
    const { db } = setupDb();
    const ssrDeps = new Set<string>();
    const rdb = wrapD1ForReadTrace(db, ssrDeps);
    await rdb.prepare("SELECT entry_id, pv, hll_data FROM entry_stats WHERE entry_id = 1").all();
    expect(ssrDeps.has("table:entry_stats")).toBe(false);

    await replacePageInputDeps(db, [
      {
        path: "/post/hello",
        tags: [
          "site:siteName",
          "site:modules.friends",
          "site:themeSettings.accentColor",
          "entry:1",
          "table:entry_stats",
        ],
      },
    ]);

    const visitTracker = createWriteProvenanceTracker();
    const wdb = wrapD1ForWriteTrace(db, visitTracker);
    await wdb
      .prepare(
        "INSERT INTO entry_stats (entry_id, pv, hll_data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(entry_id) DO UPDATE SET pv = entry_stats.pv + 1",
      )
      .bind(1, 1, "", "2026-12-21T00:00:00.000Z")
      .run();
    recordWriteForStatement(
      "INSERT INTO analytics_buckets (tier, dimension, bucket_ts, metric, dim_key, count) VALUES (1, 1, 1, 1, '/post/hello', 1)",
      [],
      [],
      visitTracker,
    );
    expect([...visitTracker.mutatedTags]).toEqual([]);
    expect([...visitTracker.structuralTables]).toEqual([]);

    const storedRows = await db
      .prepare("SELECT tag FROM page_input_deps WHERE path = ? ORDER BY tag")
      .bind("/post/hello")
      .all<{ tag: string }>();
    expect((storedRows.results ?? []).map((r) => r.tag)).toEqual(["entry:1", "site:siteName"]);
  });

  test("replacePageInputDeps performs zero writes when target tags are unchanged", async () => {
    const { sqlite, db } = setupDb();
    const initialTags = ["site:siteName", "entry:1", "site:modules.entries"];
    await replacePageInputDeps(db, [{ path: "/post/unchanged", tags: initialTags }]);

    const writeSqls: string[] = [];
    const countingDb = {
      prepare: (sql: string) => {
        const wrap = (inner: D1PreparedStatement): D1PreparedStatement =>
          ({
            bind: (...vals: unknown[]) => wrap(inner.bind(...vals)),
            all: async () => {
              if (/^\s*(INSERT|DELETE|UPDATE|REPLACE)\b/i.test(sql)) writeSqls.push(sql);
              return inner.all();
            },
            first: () => inner.first(),
            run: async () => {
              if (/^\s*(INSERT|DELETE|UPDATE|REPLACE)\b/i.test(sql)) writeSqls.push(sql);
              return inner.run();
            },
          }) as unknown as D1PreparedStatement;
        return wrap(db.prepare(sql));
      },
      batch: (stmts: D1PreparedStatement[]) => db.batch(stmts),
      exec: (sql: string) => db.exec(sql),
    } as unknown as D1Database;

    await replacePageInputDeps(countingDb, [{ path: "/post/unchanged", tags: initialTags }]);
    expect(writeSqls).toHaveLength(0);
    const rows = sqlite
      .prepare("SELECT tag FROM page_input_deps WHERE path = ? ORDER BY tag")
      .all("/post/unchanged") as Array<{ tag: string }>;
    expect(rows.map((r) => r.tag)).toEqual(["entry:1", "site:siteName"]);
  });
});
