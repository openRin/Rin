import { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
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
import { BUNDLED_PLUGIN_MIGRATIONS } from "../../.rin/generated/plugin-migrations.ts";
import categoriesSsrPlugin from "../../plugins/categories/src/ssr.tsx";
import commentsSsrPlugin from "../../plugins/comments/src/ssr.tsx";
import {
  ENTRIES_SETTING_PROVENANCE_RULES,
  ENTRIES_TABLE_PROVENANCE_RULES,
} from "../../plugins/entries/src/provenance.ts";
import entriesSsrPlugin from "../../plugins/entries/src/ssr.tsx";
import tagsSsrPlugin from "../../plugins/tags/src/ssr.tsx";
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

function setupFullPluginDb() {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const mig of [...BUNDLED_MIGRATIONS, ...BUNDLED_PLUGIN_MIGRATIONS]) {
    sqlite.exec(mig.sql);
  }
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS page_input_deps (
      tag TEXT NOT NULL,
      path TEXT NOT NULL,
      PRIMARY KEY (tag, path)
    );
    CREATE INDEX IF NOT EXISTS idx_page_input_deps_path ON page_input_deps (path);
  `);
  return { sqlite, db: createSqliteD1Mock(sqlite) };
}

function captureSsrPlugin(
  plugin: { apply: (ctx: never, opts: never) => void },
  opts: { id?: string } = {},
) {
  const pages = new Map<
    string,
    { load: (ctx: Record<string, unknown>, params: Record<string, string>) => Promise<unknown> }
  >();
  const batchExtensions = new Map<
    string,
    Array<(arg: Record<string, unknown>) => Record<string, unknown> | null>
  >();
  const mockSsr = {
    addNavItem: () => () => {},
    addSlot: () => () => {},
    addLiveFragment: () => () => {},
    addPage: (def: {
      id: string;
      load: (ctx: Record<string, unknown>, params: Record<string, string>) => Promise<unknown>;
    }) => {
      pages.set(def.id, def);
      return () => {};
    },
    extendPageBatch: (
      kind: string,
      fn: (arg: Record<string, unknown>) => Record<string, unknown> | null,
    ) => {
      const list = batchExtensions.get(kind) ?? [];
      list.push(fn);
      batchExtensions.set(kind, list);
      return () => {};
    },
  };
  plugin.apply(
    {
      require: (name: string) => (name === "ssr" ? mockSsr : undefined),
      service: () => undefined,
      onDispose: () => {},
      id: opts.id,
    } as never,
    {} as never,
  );
  return { pages, batchExtensions };
}

function mergeBatchContributors(
  extensions: Array<(arg: Record<string, unknown>) => Record<string, unknown> | null>,
) {
  return extensions.map((factory) => ({
    buildFilter: (session: unknown, ctx: Record<string, unknown>) => {
      const ext = factory({ db: session, params: ctx }) as {
        filter?: {
          whereSql: string;
          whereArgs: unknown[];
          rtt1Statements?: unknown[];
          parseRtt1?: (results: unknown[], state: Record<string, unknown>) => void;
        } | null;
      } | null;
      if (!ext?.filter) return null;
      const filter = ext.filter;
      return {
        whereSql: filter.whereSql,
        whereArgs: filter.whereArgs,
        rtt1Statements: filter.rtt1Statements ?? [],
        parseRtt1: filter.parseRtt1
          ? (results: unknown[], offset: number, state: Record<string, unknown>) => {
              filter.parseRtt1!(
                results.slice(offset, offset + (filter.rtt1Statements?.length ?? 0)),
                state,
              );
              return filter.rtt1Statements?.length ?? 0;
            }
          : undefined,
      };
    },
    buildStatements: (session: unknown, ctx: Record<string, unknown>) => {
      const ext = factory({ db: session, params: ctx }) as { statements?: unknown[] } | null;
      return ext?.statements ?? [];
    },
    parseResults: (
      results: unknown[],
      offset: number,
      state: Record<string, unknown>,
      _variants: unknown,
      stmtCount = 0,
    ) => {
      const ext = factory({ db: state.__db, params: state.__params ?? {} }) as {
        parse?: (results: unknown[], state: Record<string, unknown>) => void;
      } | null;
      if (!ext?.parse) return stmtCount;
      ext.parse(results.slice(offset, offset + stmtCount), state);
      return stmtCount;
    },
  }));
}

function registerBlogProvenanceRules() {
  for (const rule of ENTRIES_TABLE_PROVENANCE_RULES) {
    registerTableProvenance(rule);
  }
  for (const rule of ENTRIES_SETTING_PROVENANCE_RULES) {
    registerSettingProvenance(rule);
  }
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
  registerTableProvenance({ table: "media_references", ignore: true, privateFallback: true });
  registerTableProvenance({ table: "entry_revisions", ignore: true, privateFallback: true });
  registerTableProvenance({ table: "entries_fts", ignore: true, privateFallback: true });
  registerTableProvenance({ tablePrefix: "analytics_", ignore: true, privateFallback: true });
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

  test("entry detail SSR with tags, empty comments, and categories records entry:<id> and NOT entries:list", async () => {
    const { sqlite, db } = setupFullPluginDb();
    const now = "2026-12-23T07:50:00.000Z";
    sqlite.exec(`
      INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at)
      VALUES (1, 'admin', 'Admin', 'h', 'admin', 'active', '${now}', '${now}');
      INSERT INTO categories (id, slug, name, description, sort_order, created_at, updated_at)
      VALUES (1, 'notes', 'Notes', '', 0, '${now}', '${now}');
      INSERT INTO entries (id, slug, type, status, author_id, pinned, listed, published_at, created_at, updated_at, category_id)
      VALUES (60, 'linear-layout-divider', 'post', 'published', 1, 0, 1, '${now}', '${now}', '${now}', 1);
      INSERT INTO entry_translations (id, entry_id, locale, title, summary, content_md, rendered_html, plain_text, sort_order, updated_at)
      VALUES (548, 60, 'zh-CN', 'Title', 'Summary', 'Hello', '<p>Hello</p>', 'Hello', 0, '${now}');
      INSERT INTO tags (id, slug, name, created_at) VALUES (3, 'android', 'Android', '${now}');
      INSERT INTO entry_tags (entry_id, tag_id, created_at) VALUES (60, 3, '${now}');
    `);

    const entriesMod = captureSsrPlugin(entriesSsrPlugin);
    const tagsMod = captureSsrPlugin(tagsSsrPlugin);
    const commentsMod = captureSsrPlugin(commentsSsrPlugin);
    const categoriesMod = captureSsrPlugin(categoriesSsrPlugin);
    const entryExts = [
      ...(tagsMod.batchExtensions.get("entry") ?? []),
      ...(commentsMod.batchExtensions.get("entry") ?? []),
      ...(categoriesMod.batchExtensions.get("entry") ?? []),
    ];

    const deps = new Set<string>();
    const rdb = wrapD1ForReadTrace(db, deps);
    const contributors = entryExts.map((factory) => ({
      buildStatements: (session: unknown, ctx: Record<string, unknown>) =>
        ((factory({ db: session, params: ctx }) as { statements?: unknown[] } | null)?.statements ??
          []) as D1PreparedStatement[],
      parseResults: (
        results: unknown[],
        offset: number,
        state: Record<string, unknown>,
        _variants: unknown,
        stmtCount = 0,
      ) => {
        const ext = factory({
          db: rdb,
          params: {
            subQuery: "(SELECT e.id FROM entries e WHERE e.slug = ? LIMIT 1)",
            bindArgs: ["linear-layout-divider"],
          },
        }) as { parse?: (results: unknown[], state: Record<string, unknown>) => void } | null;
        ext?.parse?.(results.slice(offset, offset + stmtCount), state);
        return stmtCount;
      },
    }));

    const detailPage = entriesMod.pages.get("entries:detail")!;
    const loaded = await detailPage.load(
      {
        db: rdb,
        url: new URL("https://rin.example/post/linear-layout-divider"),
        locale: "zh-CN",
        getBatchContributors: (kind: string) => (kind === "entry" ? contributors : []),
      },
      { lookup: "linear-layout-divider", type: "post", decodedPath: "/post/linear-layout-divider" },
    );
    expect(loaded).not.toBeNull();
    expect(deps.has("entry:60")).toBe(true);
    expect(deps.has("entries:list")).toBe(false);
  });

  test("tag detail SSR avoids tags.id collision as entry:<id> and drops entries:list on single-page tags", async () => {
    const { sqlite, db } = setupFullPluginDb();
    const now = "2026-12-23T07:50:00.000Z";
    sqlite.exec(`
      INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at)
      VALUES (1, 'admin', 'Admin', 'h', 'admin', 'active', '${now}', '${now}');
      INSERT INTO tags (id, slug, name, created_at) VALUES (60, 'rss', 'RSS', '${now}');
      INSERT INTO entries (id, slug, type, status, author_id, pinned, listed, published_at, created_at, updated_at)
      VALUES (59, 'ai-random-thoughts', 'post', 'published', 1, 0, 1, '${now}', '${now}', '${now}');
      INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text, sort_order, updated_at)
      VALUES (59, 'zh-CN', 'AI Thoughts', 'Sum', 'Body', '<p>Body</p>', 'Body', 0, '${now}');
      INSERT INTO entry_tags (entry_id, tag_id, created_at) VALUES (59, 60, '${now}');
    `);

    const tagsMod = captureSsrPlugin(tagsSsrPlugin);
    const entriesExts = tagsMod.batchExtensions.get("entries") ?? [];
    const tagDetailPage = tagsMod.pages.get("tag-detail")!;
    const deps = new Set<string>();
    const rdb = wrapD1ForReadTrace(db, deps);
    const contributors = mergeBatchContributors(entriesExts);

    const singleLoaded = await tagDetailPage.load(
      {
        db: rdb,
        url: new URL("https://rin.example/tags/rss"),
        locale: "zh-CN",
        siteHint: { pageSize: 10 },
        getBatchContributors: (kind: string) => (kind === "entries" ? contributors : []),
      },
      { slug: "rss" },
    );
    expect(singleLoaded).not.toBeNull();
    expect(deps.has("entry:59")).toBe(true);
    expect(deps.has("entry:60")).toBe(false);
    expect(deps.has("entries:list")).toBe(false);

    // Multi-page tag (total > pageSize) must retain entries:list for pagination boundary soundness.
    sqlite.exec(`
      INSERT INTO entries (id, slug, type, status, author_id, pinned, listed, published_at, created_at, updated_at)
      VALUES (61, 'second-rss-post', 'post', 'published', 1, 0, 1, '${now}', '${now}', '${now}');
      INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text, sort_order, updated_at)
      VALUES (61, 'zh-CN', 'Second', 'Sum', 'Body', '<p>Body</p>', 'Body', 0, '${now}');
      INSERT INTO entry_tags (entry_id, tag_id, created_at) VALUES (61, 60, '${now}');
    `);
    const multiDeps = new Set<string>();
    const multiRdb = wrapD1ForReadTrace(db, multiDeps);
    const multiLoaded = await tagDetailPage.load(
      {
        db: multiRdb,
        url: new URL("https://rin.example/tags/rss"),
        locale: "zh-CN",
        siteHint: { pageSize: 1 },
        getBatchContributors: (kind: string) => (kind === "entries" ? contributors : []),
      },
      { slug: "rss" },
    );
    expect(multiLoaded).not.toBeNull();
    expect(multiDeps.has("entries:list")).toBe(true);
  });

  test("category detail SSR drops entries:list on single-page categories and category_id update is structural", async () => {
    const { sqlite, db } = setupFullPluginDb();
    const now = "2026-12-23T07:50:00.000Z";
    sqlite.exec(`
      INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at)
      VALUES (1, 'admin', 'Admin', 'h', 'admin', 'active', '${now}', '${now}');
      INSERT INTO categories (id, slug, name, description, sort_order, created_at, updated_at)
      VALUES (1, 'notes', 'Notes', '', 0, '${now}', '${now}');
      INSERT INTO entries (id, slug, type, status, author_id, pinned, listed, published_at, created_at, updated_at, category_id)
      VALUES (59, 'cat-post', 'post', 'published', 1, 0, 1, '${now}', '${now}', '${now}', 1);
      INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text, sort_order, updated_at)
      VALUES (59, 'zh-CN', 'Cat Post', 'Sum', 'Body', '<p>Body</p>', 'Body', 0, '${now}');
    `);

    const categoriesMod = captureSsrPlugin(categoriesSsrPlugin);
    const entriesExts = categoriesMod.batchExtensions.get("entries") ?? [];
    const categoryDetailPage = categoriesMod.pages.get("category-detail")!;
    const deps = new Set<string>();
    const rdb = wrapD1ForReadTrace(db, deps);
    const contributors = mergeBatchContributors(entriesExts);

    const loaded = await categoryDetailPage.load(
      {
        db: rdb,
        url: new URL("https://rin.example/categories/notes"),
        locale: "zh-CN",
        siteHint: { pageSize: 10 },
        getBatchContributors: (kind: string) => (kind === "entries" ? contributors : []),
      },
      { slug: "notes" },
    );
    expect(loaded).not.toBeNull();
    expect(deps.has("entry:59")).toBe(true);
    expect(deps.has("entries:list")).toBe(false);

    const tracker = createWriteProvenanceTracker();
    recordWriteForStatement(
      "UPDATE entries SET category_id = ?, updated_at = ? WHERE id = ?",
      [2, now, 59],
      [],
      tracker,
    );
    expect(tracker.structuralTables.has("entries")).toBe(true);
  });

  test("entry_translations updates emit entry:<entryId> (not translation row id) and internal tables are ignored", () => {
    const tracker = createWriteProvenanceTracker();
    recordWriteForStatement(
      "UPDATE entry_translations SET content_md = ?, render_version = ?, updated_at = ? WHERE entry_id = ? AND id = ?",
      ["body", 0, "now", 60, 548],
      [],
      tracker,
    );
    expect(tracker.mutatedTags.has("entry:60")).toBe(true);
    expect(tracker.mutatedTags.has("entry:548")).toBe(false);

    const internalTracker = createWriteProvenanceTracker();
    recordWriteForStatement(
      "INSERT INTO media_references (media_key, ref_kind, ref_id, ref_label) VALUES (?, ?, ?, ?)",
      ["k", "entry", 60, "Title"],
      [],
      internalTracker,
    );
    recordWriteForStatement(
      "INSERT INTO entry_revisions (entry_id, locale, title, summary, content_md, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [60, "zh-CN", "T", "S", "C", "save", "now"],
      [],
      internalTracker,
    );
    recordWriteForStatement("DELETE FROM entries_fts WHERE rowid = ?", [548], [], internalTracker);
    expect([...internalTracker.mutatedTags]).toEqual([]);
    expect([...internalTracker.structuralTables]).toEqual([]);
  });

  test("cover_image edit on entry 60 does not overflow with 250+ indexed pages", async () => {
    const { db } = setupDb();
    const entries: Array<{ path: string; tags: string[] }> = [];
    for (let i = 1; i <= 100; i += 1) {
      entries.push({ path: `/post/p-${i}`, tags: ["site:siteName", `entry:${i}`] });
    }
    for (let i = 1; i <= 120; i += 1) {
      entries.push({
        path: `/tags/tag-${i}`,
        tags: ["site:siteName", `entry:${i === 60 ? 60 : (i % 50) + 1}`],
      });
    }
    for (let i = 1; i <= 20; i += 1) {
      entries.push({ path: `/list-${i}`, tags: ["site:siteName", "entries:list"] });
    }
    await replacePageInputDeps(db, entries);

    const tracker = createWriteProvenanceTracker();
    recordWriteForStatement(
      "UPDATE entries SET cover_image = ?, updated_at = ? WHERE id = ?",
      ["https://blobs.example/cover.svg", "now", 60],
      [],
      tracker,
    );
    expect([...tracker.structuralTables]).toEqual([]);
    const hit = await lookupAffectedPages(db, [...tracker.mutatedTags], 200);
    expect(hit.overflow).toBe(false);
    expect(hit.paths).toContain("/post/p-60");
    expect(hit.paths).toContain("/tags/tag-60");
    expect(hit.paths).toContain("/list-1");
    expect(hit.paths).not.toContain("/post/p-59");
    expect(hit.paths).not.toContain("/tags/tag-59");
    expect(hit.paths.length).toBe(22);
  });
});
