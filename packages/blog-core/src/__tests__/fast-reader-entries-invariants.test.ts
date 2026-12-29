import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { MediaVariantDTO, PublicSiteConfig, SupportedLocale } from "@openrin/contracts/lite";
import { DEFAULT_PUBLIC_SITE_CONFIG } from "@openrin/core";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import type { TagDTO } from "../contracts/index.ts";
import * as entriesExports from "../fast-reader/entries.ts";
import {
  type FastBatchContributor,
  type FastBatchState,
  fetchPublishedEntriesBatchFast,
} from "../fast-reader/entries.ts";
import * as entryRowsExports from "../fast-reader/entry-rows.ts";

const MIGRATIONS_DIR = resolve(import.meta.dir, "../../../../migrations");
const BLOG_SCHEMA_MIGRATIONS = [
  "0000_init.sql",
  "0001_moment_translations.sql",
  "0002_entry_translation_order.sql",
  "0011_entry_password.sql",
  "0012_entry_pinned_at.sql",
];

const DEFAULT_I18N = {
  defaultLocale: "zh-CN",
  enabledLocales: ["zh-CN", "en"],
  showUntranslatedInList: true,
};

type Row = Record<string, unknown>;
type BatchResults = D1Result<unknown>[];

interface SeedTranslation {
  locale: string;
  title?: string;
  summary?: string;
  html?: string;
  sortOrder?: number;
}

interface SeedEntryInput {
  slug: string;
  type?: string;
  status?: string;
  listed?: number;
  pinned?: number;
  pinnedAt?: string | null;
  publishedAt?: string | null;
  coverImage?: string | null;
  passwordHash?: string | null;
  passwordHint?: string | null;
  authorId?: number;
  translations: SeedTranslation[];
}

interface HarnessStats {
  batchCalls: number;
  allCalls: number;
  withSessionCalls: number;
  batchSizes: number[];
}

interface Harness {
  d1: D1Database;
  sqlite: Database;
  stats: HarnessStats;
  setBatchError: (err: Error | null) => void;
  setBatchResultMapper: (mapper: ((results: BatchResults) => BatchResults) | null) => void;
  setBatchInterceptor: (
    interceptor:
      | ((
          stmts: D1PreparedStatement[],
          execute: () => Promise<BatchResults>,
        ) => Promise<BatchResults>)
      | null,
  ) => void;
}

function setI18nSetting(sqlite: Database, config: Record<string, unknown>): void {
  sqlite
    .prepare(
      "INSERT OR REPLACE INTO site_settings (key, value_json, is_public) VALUES ('i18n.config', ?, 1)",
    )
    .run(JSON.stringify(config));
}

function setSiteSetting(sqlite: Database, key: string, value: unknown): void {
  sqlite
    .prepare("INSERT OR REPLACE INTO site_settings (key, value_json, is_public) VALUES (?, ?, 1)")
    .run(key, JSON.stringify(value));
}

function createSqliteDb(i18n: Record<string, unknown> = DEFAULT_I18N): Database {
  const sqlite = new Database(":memory:");
  for (const mig of BUNDLED_MIGRATIONS) sqlite.exec(mig.sql);
  for (const file of BLOG_SCHEMA_MIGRATIONS) {
    sqlite.exec(readFileSync(resolve(MIGRATIONS_DIR, file), "utf8"));
  }
  sqlite.exec(`
    INSERT INTO users (id, username, display_name, avatar_url, role, status)
    VALUES (1, 'admin', 'Admin', NULL, 'admin', 'active');
  `);
  setI18nSetting(sqlite, i18n);
  return sqlite;
}

function addEntry(sqlite: Database, input: SeedEntryInput): number {
  const now = "2026-01-01T00:00:00.000Z";
  const authorId = input.authorId ?? 1;
  const publishedAt = input.publishedAt === undefined ? now : input.publishedAt;
  const res = sqlite
    .prepare(
      `INSERT INTO entries (slug, type, status, author_id, cover_image, pinned, listed, pinned_at, password_hash, password_hint, published_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.slug,
      input.type ?? "post",
      input.status ?? "published",
      authorId,
      input.coverImage ?? null,
      input.pinned ?? 0,
      input.listed ?? 1,
      input.pinnedAt ?? null,
      input.passwordHash ?? null,
      input.passwordHint ?? null,
      publishedAt,
      now,
      now,
    );
  const entryId = Number(res.lastInsertRowid);
  const insTr = sqlite.prepare(
    `INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text, sort_order, updated_at)
     VALUES (?, ?, ?, ?, 'body', ?, 'plain body', ?, ?)`,
  );
  input.translations.forEach((tr, idx) => {
    const title = tr.title ?? input.slug;
    insTr.run(
      entryId,
      tr.locale,
      title,
      tr.summary ?? "",
      tr.html ?? `<p>${input.slug}-${tr.locale}</p>`,
      tr.sortOrder ?? idx,
      now,
    );
  });
  return entryId;
}

function addEntriesBulk(sqlite: Database, inputs: SeedEntryInput[]): number[] {
  const ids: number[] = [];
  sqlite.exec("BEGIN");
  try {
    for (const input of inputs) ids.push(addEntry(sqlite, input));
    sqlite.exec("COMMIT");
  } catch (err) {
    sqlite.exec("ROLLBACK");
    throw err;
  }
  return ids;
}

function createHarness(sqlite: Database): Harness {
  const stats: HarnessStats = { batchCalls: 0, allCalls: 0, withSessionCalls: 0, batchSizes: [] };
  const executors = new WeakMap<D1PreparedStatement, () => Promise<D1Result<unknown>>>();
  let batchError: Error | null = null;
  let resultMapper: ((results: BatchResults) => BatchResults) | null = null;
  let interceptor:
    | ((
        stmts: D1PreparedStatement[],
        execute: () => Promise<BatchResults>,
      ) => Promise<BatchResults>)
    | null = null;

  const prepare = (sql: string) => {
    const makeStmt = (bound: unknown[]) => {
      const execute = async (): Promise<D1Result<unknown>> =>
        ({
          results: sqlite.prepare(sql).all(...(bound as [])) as Row[],
          success: true,
          meta: {},
        }) as unknown as D1Result<unknown>;
      const stmt = {
        bind(...values: unknown[]) {
          return makeStmt(values);
        },
        async all() {
          stats.allCalls += 1;
          return execute();
        },
        async first() {
          stats.allCalls += 1;
          const res = await execute();
          return res.results[0] ?? null;
        },
        async run() {
          stats.allCalls += 1;
          sqlite.prepare(sql).run(...(bound as []));
          return { results: [], success: true, meta: {} };
        },
      };
      const d1Stmt = stmt as unknown as D1PreparedStatement;
      executors.set(d1Stmt, execute);
      return d1Stmt;
    };
    return makeStmt([]);
  };

  const batch = async (stmts: D1PreparedStatement[]): Promise<BatchResults> => {
    stats.batchCalls += 1;
    stats.batchSizes.push(stmts.length);
    if (batchError) throw batchError;
    const executeAll = async () => {
      const results: BatchResults = [];
      for (const stmt of stmts) {
        const exec = executors.get(stmt);
        results.push(exec ? await exec() : await stmt.all());
      }
      return results;
    };
    const results = interceptor ? await interceptor(stmts, executeAll) : await executeAll();
    return resultMapper ? resultMapper(results) : results;
  };

  const session = {
    prepare,
    batch,
    getBookmark: () => "invariant-test-bookmark",
  };
  const client = {
    prepare,
    batch,
    withSession() {
      stats.withSessionCalls += 1;
      return session;
    },
  };
  return {
    d1: client as unknown as D1Database,
    sqlite,
    stats,
    setBatchError: (err) => {
      batchError = err;
    },
    setBatchResultMapper: (mapper) => {
      resultMapper = mapper;
    },
    setBatchInterceptor: (fn) => {
      interceptor = fn;
    },
  };
}

function makePreloadedSite(
  i18n: Partial<PublicSiteConfig["i18n"]> = {},
  overrides: Partial<PublicSiteConfig> = {},
): PublicSiteConfig {
  return {
    ...structuredClone(DEFAULT_PUBLIC_SITE_CONFIG),
    ...overrides,
    i18n: {
      defaultLocale: "zh-CN",
      enabledLocales: ["zh-CN", "en"],
      showUntranslatedInList: true,
      ...overrides.i18n,
      ...i18n,
    },
  };
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const v of Object.values(value as Row)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

function slugsOf(items: Array<{ slug: string }>): string[] {
  return items.map((i) => i.slug);
}

function makeVariant(overrides: Partial<MediaVariantDTO>): MediaVariantDTO {
  return {
    id: 1,
    assetId: 1,
    preset: "sm",
    width: 200,
    height: 200,
    key: "variant-key",
    url: "https://cdn.test/variant.webp",
    mimeType: "image/webp",
    sizeBytes: 1234,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("(1) 1-RTT fast path, cfg CTE locale visibility, and defaultLocale fallbacks", () => {
  test("without preloadedSite and with pagination executes in exactly 1 batch RTT and 0 all() calls", async () => {
    const sqlite = createSqliteDb();
    setSiteSetting(sqlite, "site.name", "Invariant Site");
    addEntry(sqlite, { slug: "p1", translations: [{ locale: "zh-CN" }, { locale: "en" }] });
    addEntry(sqlite, { slug: "p2", translations: [{ locale: "zh-CN" }] });
    const h = createHarness(sqlite);

    const res = await fetchPublishedEntriesBatchFast(h.d1, {
      type: "post",
      pagination: { limit: 10, offset: 0, locale: "en" },
    });

    expect(h.stats.batchCalls).toBe(1);
    expect(h.stats.allCalls).toBe(0);
    expect(h.stats.batchSizes).toEqual([3]);
    expect(res.site.siteName).toBe("Invariant Site");
    expect(slugsOf(res.mapEntries("en").items).sort()).toEqual(["p1", "p2"]);
  });

  test("showUntranslatedInList=false hides entries missing requested non-default locale in SQL and total", async () => {
    const sqlite = createSqliteDb({
      defaultLocale: "zh-CN",
      enabledLocales: ["zh-CN", "en"],
      showUntranslatedInList: false,
    });
    addEntry(sqlite, {
      slug: "translated",
      publishedAt: "2026-02-01T00:00:00.000Z",
      translations: [{ locale: "zh-CN" }, { locale: "en" }],
    });
    addEntry(sqlite, {
      slug: "zh-only",
      publishedAt: "2026-03-01T00:00:00.000Z",
      translations: [{ locale: "zh-CN" }],
    });
    const h = createHarness(sqlite);

    const res = await fetchPublishedEntriesBatchFast(h.d1, {
      pagination: { limit: 10, offset: 0, locale: "en" },
    });
    const mapped = res.mapEntries("en");

    expect(h.stats.batchCalls).toBe(1);
    expect(h.stats.allCalls).toBe(0);
    expect(slugsOf(mapped.items)).toEqual(["translated"]);
    expect(mapped.total).toBe(1);
    expect(mapped.items[0]?.isFallbackLocale).toBe(false);
    expect(mapped.items[0]?.locale).toBe("en");
  });

  test("showUntranslatedInList=true shows fallback locale and keeps SQL total", async () => {
    const sqlite = createSqliteDb({
      defaultLocale: "zh-CN",
      enabledLocales: ["zh-CN", "en"],
      showUntranslatedInList: true,
    });
    addEntry(sqlite, { slug: "translated", translations: [{ locale: "zh-CN" }, { locale: "en" }] });
    addEntry(sqlite, { slug: "zh-only", translations: [{ locale: "zh-CN" }] });
    const h = createHarness(sqlite);

    const res = await fetchPublishedEntriesBatchFast(h.d1, {
      pagination: { limit: 10, offset: 0, locale: "en" },
    });
    const mapped = res.mapEntries("en");

    expect(h.stats.batchCalls).toBe(1);
    expect(h.stats.allCalls).toBe(0);
    expect(mapped.total).toBe(2);
    expect(mapped.items).toHaveLength(2);
    const fallback = mapped.items.find((i) => i.slug === "zh-only");
    expect(fallback?.locale).toBe("zh-CN");
    expect(fallback?.requestedLocale).toBe("en");
    expect(fallback?.isFallbackLocale).toBe(true);
  });

  test("defaultLocale missing falls back to enabledLocales[0] before zh-CN in cfg CTE", async () => {
    const sqlite = createSqliteDb({
      enabledLocales: ["en", "ja"],
      showUntranslatedInList: false,
    });
    addEntry(sqlite, { slug: "en-only", translations: [{ locale: "en" }] });
    addEntry(sqlite, { slug: "ja-only", translations: [{ locale: "ja" }] });
    const h = createHarness(sqlite);

    const enRes = await fetchPublishedEntriesBatchFast(h.d1, {
      pagination: { limit: 10, offset: 0, locale: "en" },
    });
    // Effective default locale resolves to enabledLocales[0] ('en'), so 'en' is non-strict and both show.
    expect(
      enRes
        .mapEntries("en")
        .items.map((i) => i.slug)
        .sort(),
    ).toEqual(["en-only", "ja-only"]);
    expect(enRes.mapEntries("en").total).toBe(2);

    const jaRes = await fetchPublishedEntriesBatchFast(h.d1, {
      pagination: { limit: 10, offset: 0, locale: "ja" },
    });
    expect(slugsOf(jaRes.mapEntries("ja").items)).toEqual(["ja-only"]);
    expect(jaRes.mapEntries("ja").total).toBe(1);
  });

  test("both defaultLocale and enabledLocales[0] missing fall back to zh-CN in cfg CTE", async () => {
    const sqlite = createSqliteDb({ showUntranslatedInList: false });
    addEntry(sqlite, { slug: "zh-only", translations: [{ locale: "zh-CN" }] });
    addEntry(sqlite, { slug: "en-only", translations: [{ locale: "en" }] });
    const h = createHarness(sqlite);

    const zhRes = await fetchPublishedEntriesBatchFast(h.d1, {
      pagination: { limit: 10, offset: 0, locale: "zh-CN" },
    });
    expect(
      zhRes
        .mapEntries("zh-CN")
        .items.map((i) => i.slug)
        .sort(),
    ).toEqual(["en-only", "zh-only"]);

    const enRes = await fetchPublishedEntriesBatchFast(h.d1, {
      pagination: { limit: 10, offset: 0, locale: "en" },
    });
    expect(slugsOf(enRes.mapEntries("en").items)).toEqual(["en-only"]);
    expect(enRes.mapEntries("en").total).toBe(1);
    expect(h.stats.allCalls).toBe(0);
  });
});

describe("(2) preloadedSite path behavior", () => {
  test("skips site query (only entry + count statements), returns preloadedSite verbatim and untouched", async () => {
    const sqlite = createSqliteDb();
    setSiteSetting(sqlite, "site.name", "DB Site Name");
    addEntry(sqlite, { slug: "p1", translations: [{ locale: "zh-CN" }] });
    const h = createHarness(sqlite);
    const preloadedSite = deepFreeze(
      makePreloadedSite({}, { siteName: "Preloaded Name", siteAvatar: "/pa.png" }),
    );
    const snapshot = structuredClone(preloadedSite);

    const res = await fetchPublishedEntriesBatchFast(h.d1, {
      preloadedSite,
      pagination: { limit: 10, offset: 0, locale: "zh-CN" },
    });

    expect(h.stats.batchCalls).toBe(1);
    expect(h.stats.allCalls).toBe(0);
    expect(h.stats.batchSizes).toEqual([2]);
    expect(res.site).toBe(preloadedSite);
    expect(res.site.siteName).toBe("Preloaded Name");
    expect(preloadedSite).toEqual(snapshot);
  });

  test("initialHideLocale filters by locale when !showUntranslatedInList and locale != defaultLocale", async () => {
    const sqlite = createSqliteDb();
    addEntry(sqlite, { slug: "both", translations: [{ locale: "zh-CN" }, { locale: "en" }] });
    addEntry(sqlite, { slug: "zh-only", translations: [{ locale: "zh-CN" }] });
    const h = createHarness(sqlite);
    const strictSite = makePreloadedSite({ showUntranslatedInList: false });

    const nonDefault = await fetchPublishedEntriesBatchFast(h.d1, {
      preloadedSite: strictSite,
      pagination: { limit: 10, offset: 0, locale: "en" },
    });
    expect(slugsOf(nonDefault.mapEntries("en").items)).toEqual(["both"]);
    expect(nonDefault.mapEntries("en").total).toBe(1);

    const defaultLocale = await fetchPublishedEntriesBatchFast(h.d1, {
      preloadedSite: strictSite,
      pagination: { limit: 10, offset: 0, locale: "zh-CN" },
    });
    expect(defaultLocale.mapEntries("zh-CN").items).toHaveLength(2);

    const lenientSite = makePreloadedSite({ showUntranslatedInList: true });
    const lenient = await fetchPublishedEntriesBatchFast(h.d1, {
      preloadedSite: lenientSite,
      pagination: { limit: 10, offset: 0, locale: "en" },
    });
    expect(lenient.mapEntries("en").items).toHaveLength(2);
  });

  test("does not push preloaded siteAvatar/siteFavicon into contributor mediaUrls", async () => {
    const sqlite = createSqliteDb();
    sqlite.exec("UPDATE users SET avatar_url = '/author-avatar.png' WHERE id = 1");
    addEntry(sqlite, {
      slug: "with-media",
      coverImage: "/cover.png",
      translations: [{ locale: "zh-CN" }],
    });
    const h = createHarness(sqlite);
    const preloadedSite = makePreloadedSite(
      {},
      { siteAvatar: "/site-avatar.png", siteFavicon: "/site-favicon.png" },
    );
    let afterMediaUrls: readonly string[] | undefined;
    let afterCalls = 0;
    const contrib: FastBatchContributor = {
      afterBatch: async (_session, ctx) => {
        afterCalls += 1;
        afterMediaUrls = [...ctx.mediaUrls];
      },
    };

    await fetchPublishedEntriesBatchFast(h.d1, {
      preloadedSite,
      contributors: [contrib],
      pagination: { limit: 10, locale: "zh-CN" },
    });

    expect(afterCalls).toBe(1);
    expect(afterMediaUrls).toHaveLength(2);
    expect(new Set(afterMediaUrls)).toEqual(new Set(["/cover.png", "/author-avatar.png"]));
  });
});

describe("(3) HTML hydration RTT1/RTT2 paths and password zero-leak", () => {
  test("includeHtml with pagination.locale hydrates in RTT1 in 1 batch RTT and filters locale/sort_order", async () => {
    const sqlite = createSqliteDb();
    const id = addEntry(sqlite, {
      slug: "multi",
      translations: [
        { locale: "zh-CN", html: "<p>zh</p>", sortOrder: 0 },
        { locale: "en", html: "<p>en</p>", sortOrder: 1 },
        { locale: "ja", html: "<p>ja</p>", sortOrder: 2 },
      ],
    });
    const h = createHarness(sqlite);

    const res = await fetchPublishedEntriesBatchFast(h.d1, {
      includeHtml: true,
      pagination: { limit: 10, offset: 0, locale: "en" },
    });

    expect(h.stats.batchCalls).toBe(1);
    expect(h.stats.allCalls).toBe(0);
    expect(res.htmlByEntryLocale).toBeInstanceOf(Map);
    expect(Object.fromEntries(res.htmlByEntryLocale!)).toEqual({
      [`${id}:en`]: "<p>en</p>",
      [`${id}:zh-CN`]: "<p>zh</p>",
    });
  });

  test("includeHtml with preloadedSite (no pagination.locale) hydrates in RTT1 with 1 batch RTT", async () => {
    const sqlite = createSqliteDb();
    const id = addEntry(sqlite, {
      slug: "multi",
      translations: [
        { locale: "zh-CN", html: "<p>zh</p>", sortOrder: 0 },
        { locale: "en", html: "<p>en</p>", sortOrder: 1 },
        { locale: "ja", html: "<p>ja</p>", sortOrder: 2 },
      ],
    });
    const h = createHarness(sqlite);
    const preloadedSite = makePreloadedSite({ defaultLocale: "en" });

    const res = await fetchPublishedEntriesBatchFast(h.d1, {
      preloadedSite,
      includeHtml: true,
      pagination: { limit: 10 },
    });

    expect(h.stats.batchCalls).toBe(1);
    expect(h.stats.allCalls).toBe(0);
    expect(Object.fromEntries(res.htmlByEntryLocale!)).toEqual({
      [`${id}:en`]: "<p>en</p>",
      [`${id}:zh-CN`]: "<p>zh</p>",
    });
  });

  test("includeHtml without locale and without preloadedSite uses single all() in RTT2 at <= 80 entries", async () => {
    const sqlite = createSqliteDb();
    const inputs: SeedEntryInput[] = Array.from({ length: 80 }, (_, i) => ({
      slug: `post-${i + 1}`,
      publishedAt: `2026-01-${String((i % 28) + 1).padStart(2, "0")}T00:00:00.000Z`,
      translations: [
        { locale: "zh-CN", html: `<p>zh-${i + 1}</p>`, sortOrder: 0 },
        { locale: "en", html: `<p>en-${i + 1}</p>`, sortOrder: 1 },
      ],
    }));
    const ids = addEntriesBulk(sqlite, inputs);
    const h = createHarness(sqlite);

    const res = await fetchPublishedEntriesBatchFast(h.d1, { includeHtml: true });

    expect(h.stats.batchCalls).toBe(1);
    expect(h.stats.allCalls).toBe(1);
    expect(res.htmlByEntryLocale?.size).toBe(80);
    for (let i = 0; i < 80; i++) {
      expect(res.htmlByEntryLocale?.get(`${ids[i]}:zh-CN`)).toBe(`<p>zh-${i + 1}</p>`);
      expect(res.htmlByEntryLocale?.has(`${ids[i]}:en`)).toBe(false);
    }
  });

  test("includeHtml without locale and without preloadedSite batches 80-sized chunks for 85 entries", async () => {
    const sqlite = createSqliteDb();
    const ids = addEntriesBulk(
      sqlite,
      Array.from({ length: 85 }, (_, i) => ({
        slug: `bulk-${i + 1}`,
        publishedAt: `2026-02-01T00:00:00.${String(i).padStart(3, "0")}Z`,
        translations: [
          { locale: "zh-CN", html: `<p>html-${i + 1}</p>`, sortOrder: 0 },
          { locale: "en", html: `<p>en-${i + 1}</p>`, sortOrder: 1 },
        ],
      })),
    );
    const h = createHarness(sqlite);

    const res = await fetchPublishedEntriesBatchFast(h.d1, { includeHtml: true });

    expect(h.stats.batchCalls).toBe(2);
    expect(h.stats.batchSizes).toEqual([3, 2]);
    expect(h.stats.allCalls).toBe(0);
    expect(res.htmlByEntryLocale?.size).toBe(85);
    ids.forEach((id, i) => {
      expect(res.htmlByEntryLocale?.get(`${id}:zh-CN`)).toBe(`<p>html-${i + 1}</p>`);
    });
  });

  test("password-protected entries never appear in htmlByEntryLocale in RTT1 or RTT2", async () => {
    for (const useRtt1 of [true, false]) {
      const sqlite = createSqliteDb();
      const protectedId = addEntry(sqlite, {
        slug: "secret",
        passwordHash: "$scrypt$hash-value",
        passwordHint: "a hint",
        translations: [
          { locale: "zh-CN", html: "<p>SECRET_ZH</p>", summary: "secret summary", sortOrder: 0 },
          { locale: "en", html: "<p>SECRET_EN</p>", sortOrder: 1 },
        ],
      });
      const openId = addEntry(sqlite, {
        slug: "open",
        translations: [{ locale: "zh-CN", html: "<p>OPEN_HTML</p>" }],
      });
      const h = createHarness(sqlite);

      const res = await fetchPublishedEntriesBatchFast(h.d1, {
        includeHtml: true,
        ...(useRtt1 ? { pagination: { limit: 10, locale: "en" as SupportedLocale } } : {}),
      });

      expect(res.htmlByEntryLocale).toBeDefined();
      for (const key of res.htmlByEntryLocale?.keys() ?? []) {
        expect(key.startsWith(`${protectedId}:`)).toBe(false);
      }
      for (const html of res.htmlByEntryLocale?.values() ?? []) {
        expect(html).not.toContain("SECRET");
      }
      expect(res.htmlByEntryLocale?.size).toBeGreaterThan(0);
      const items = res.mapEntries("zh-CN").items;
      expect(items.find((i) => i.id === protectedId)?.isProtected).toBe(true);
      expect(items.find((i) => i.id === protectedId)?.summary).toBe("");
      expect(items.find((i) => i.id === openId)?.isProtected).toBe(false);
      if (useRtt1) {
        expect(h.stats.batchCalls).toBe(1);
        expect(h.stats.allCalls).toBe(0);
      } else {
        expect(h.stats.batchCalls).toBe(1);
        expect(h.stats.allCalls).toBe(1);
      }
    }
  });

  test("includeHtml omitted or false omits htmlByEntryLocale from the returned object", async () => {
    const sqlite = createSqliteDb();
    addEntry(sqlite, { slug: "plain", translations: [{ locale: "zh-CN" }] });
    const h = createHarness(sqlite);

    const omitted = await fetchPublishedEntriesBatchFast(h.d1, { pagination: { limit: 5 } });
    const disabled = await fetchPublishedEntriesBatchFast(h.d1, {
      includeHtml: false,
      pagination: { limit: 5 },
    });

    expect("htmlByEntryLocale" in omitted).toBe(false);
    expect(omitted.htmlByEntryLocale).toBeUndefined();
    expect("htmlByEntryLocale" in disabled).toBe(false);
    expect(disabled.htmlByEntryLocale).toBeUndefined();
  });
});

describe("(4) Column fallback ladder and error handling", () => {
  test("missing pinned_at column (dropped in SQLite) recovers and orders pinned, published_at, id", async () => {
    const sqlite = createSqliteDb();
    addEntry(sqlite, {
      slug: "p1",
      pinned: 1,
      pinnedAt: "2026-12-01T00:00:00.000Z",
      publishedAt: "2026-01-01T00:00:00.000Z",
      translations: [{ locale: "zh-CN" }],
    });
    addEntry(sqlite, {
      slug: "p2",
      pinned: 1,
      pinnedAt: "2026-02-01T00:00:00.000Z",
      publishedAt: "2026-03-01T00:00:00.000Z",
      translations: [{ locale: "zh-CN" }],
    });
    addEntry(sqlite, {
      slug: "p3",
      pinned: 0,
      pinnedAt: null,
      publishedAt: "2026-04-01T00:00:00.000Z",
      translations: [{ locale: "zh-CN" }],
    });
    addEntry(sqlite, {
      slug: "p4",
      pinned: 1,
      pinnedAt: "2026-01-15T00:00:00.000Z",
      publishedAt: "2026-03-01T00:00:00.000Z",
      translations: [{ locale: "zh-CN" }],
    });
    sqlite.exec("DROP INDEX IF EXISTS entries_feed_pinned_at_idx");
    sqlite.exec("ALTER TABLE entries DROP COLUMN pinned_at");
    const h = createHarness(sqlite);

    const res = await fetchPublishedEntriesBatchFast(h.d1, { pagination: { limit: 10 } });
    const mapped = res.mapEntries("zh-CN");

    expect(h.stats.batchCalls).toBe(2);
    expect(h.stats.allCalls).toBe(0);
    expect(res.missingTables).toBeUndefined();
    expect(slugsOf(mapped.items)).toEqual(["p4", "p2", "p1", "p3"]);
  });

  test("missing password_hint selects NULL hint while keeping password_hash protection and HTML zero-leak", async () => {
    const sqlite = createSqliteDb();
    const protectedId = addEntry(sqlite, {
      slug: "locked",
      passwordHash: "$scrypt$still-active",
      passwordHint: "original hint",
      translations: [{ locale: "zh-CN", html: "<p>LOCKED HTML</p>" }],
    });
    const openId = addEntry(sqlite, {
      slug: "open",
      translations: [{ locale: "zh-CN", html: "<p>OPEN HTML</p>" }],
    });
    sqlite.exec("ALTER TABLE entries DROP COLUMN password_hint");
    const h = createHarness(sqlite);

    const res = await fetchPublishedEntriesBatchFast(h.d1, {
      includeHtml: true,
      pagination: { limit: 10, locale: "zh-CN" },
    });
    const items = res.mapEntries("zh-CN").items;

    expect(h.stats.batchCalls).toBe(2);
    const locked = items.find((i) => i.id === protectedId);
    expect(locked?.isProtected).toBe(true);
    expect(locked?.passwordHint).toBeNull();
    expect(locked?.summary).toBe("");
    expect(locked?.aiSummary).toBeNull();
    expect(res.htmlByEntryLocale?.has(`${protectedId}:zh-CN`)).toBe(false);
    expect(res.htmlByEntryLocale?.get(`${openId}:zh-CN`)).toBe("<p>OPEN HTML</p>");
  });

  test("missing password_hash drops both password columns and still returns entries", async () => {
    const sqlite = createSqliteDb();
    addEntry(sqlite, {
      slug: "was-locked",
      passwordHash: "$scrypt$hash",
      passwordHint: "hint",
      translations: [{ locale: "zh-CN", html: "<p>WAS LOCKED HTML</p>" }],
    });
    sqlite.exec("ALTER TABLE entries DROP COLUMN password_hash");
    const h = createHarness(sqlite);

    const res = await fetchPublishedEntriesBatchFast(h.d1, {
      includeHtml: true,
      pagination: { limit: 10, locale: "zh-CN" },
    });
    const items = res.mapEntries("zh-CN").items;

    expect(h.stats.batchCalls).toBe(2);
    expect(items).toHaveLength(1);
    expect(items[0]?.slug).toBe("was-locked");
    expect(items[0]?.isProtected).toBe(false);
    expect(items[0]?.passwordHint).toBeNull();
  });

  test("combined missing password_hint + pinned_at recovers via multi-step retry", async () => {
    const sqlite = createSqliteDb();
    addEntry(sqlite, {
      slug: "newer",
      passwordHash: "hash-1",
      passwordHint: "hint",
      publishedAt: "2026-05-01T00:00:00.000Z",
      translations: [{ locale: "zh-CN" }],
    });
    addEntry(sqlite, {
      slug: "older",
      publishedAt: "2026-01-01T00:00:00.000Z",
      translations: [{ locale: "zh-CN" }],
    });
    sqlite.exec("DROP INDEX IF EXISTS entries_feed_pinned_at_idx");
    sqlite.exec("ALTER TABLE entries DROP COLUMN password_hint");
    sqlite.exec("ALTER TABLE entries DROP COLUMN pinned_at");
    const h = createHarness(sqlite);

    const res = await fetchPublishedEntriesBatchFast(h.d1, { pagination: { limit: 10 } });
    const items = res.mapEntries("zh-CN").items;

    expect(h.stats.batchCalls).toBe(3);
    expect(slugsOf(items)).toEqual(["newer", "older"]);
    expect(items[0]?.isProtected).toBe(true);
    expect(items[0]?.passwordHint).toBeNull();
  });

  test("combined missing password_hash + pinned_at recovers via multi-step retry", async () => {
    const sqlite = createSqliteDb();
    addEntry(sqlite, {
      slug: "newer",
      passwordHash: "hash-1",
      passwordHint: "hint",
      publishedAt: "2026-05-01T00:00:00.000Z",
      translations: [{ locale: "zh-CN" }],
    });
    addEntry(sqlite, {
      slug: "older",
      publishedAt: "2026-01-01T00:00:00.000Z",
      translations: [{ locale: "zh-CN" }],
    });
    sqlite.exec("DROP INDEX IF EXISTS entries_feed_pinned_at_idx");
    sqlite.exec("ALTER TABLE entries DROP COLUMN password_hash");
    sqlite.exec("ALTER TABLE entries DROP COLUMN pinned_at");
    const h = createHarness(sqlite);

    const res = await fetchPublishedEntriesBatchFast(h.d1, { pagination: { limit: 10 } });
    const items = res.mapEntries("zh-CN").items;

    expect(h.stats.batchCalls).toBe(3);
    expect(slugsOf(items)).toEqual(["newer", "older"]);
    expect(items[0]?.isProtected).toBe(false);
    expect(items[0]?.passwordHint).toBeNull();
  });

  test("simulated D1 missing pinned_at error wrapper also recovers", async () => {
    const sqlite = createSqliteDb();
    addEntry(sqlite, {
      slug: "pinned-older-pub",
      pinned: 1,
      pinnedAt: "2026-12-01T00:00:00.000Z",
      publishedAt: "2026-01-01T00:00:00.000Z",
      translations: [{ locale: "zh-CN" }],
    });
    addEntry(sqlite, {
      slug: "pinned-newer-pub",
      pinned: 1,
      pinnedAt: "2026-02-01T00:00:00.000Z",
      publishedAt: "2026-06-01T00:00:00.000Z",
      translations: [{ locale: "zh-CN" }],
    });
    const h = createHarness(sqlite);
    let failuresLeft = 1;
    h.setBatchInterceptor(async (_stmts, execute) => {
      if (failuresLeft > 0) {
        failuresLeft -= 1;
        throw new Error("D1_ERROR: no such column: e.pinned_at");
      }
      return execute();
    });

    const res = await fetchPublishedEntriesBatchFast(h.d1, { pagination: { limit: 10 } });

    expect(h.stats.batchCalls).toBe(2);
    expect(h.stats.allCalls).toBe(0);
    expect(slugsOf(res.mapEntries("zh-CN").items)).toEqual([
      "pinned-newer-pub",
      "pinned-older-pub",
    ]);
  });

  test("non-missing-column / non-missing-table errors rethrow immediately without retrying", async () => {
    const sqlite = createSqliteDb();
    addEntry(sqlite, { slug: "a", translations: [{ locale: "zh-CN" }] });
    for (const message of [
      "D1_ERROR: database is locked",
      "D1_ERROR: UNIQUE constraint failed: entries.slug",
    ]) {
      const h = createHarness(sqlite);
      h.setBatchError(new Error(message));
      await expect(
        fetchPublishedEntriesBatchFast(h.d1, { pagination: { limit: 5 } }),
      ).rejects.toThrow(message);
      expect(h.stats.batchCalls).toBe(1);
    }
  });

  test("missing table error returns DEFAULT_PUBLIC_SITE_CONFIG fallback and empty mapEntries", async () => {
    const sqlite = createSqliteDb();
    sqlite.exec("DROP TABLE entries");
    const h = createHarness(sqlite);

    const res = await fetchPublishedEntriesBatchFast(h.d1, { pagination: { limit: 5 } });

    expect(res.site).toBe(DEFAULT_PUBLIC_SITE_CONFIG);
    expect(res.tag).toBeNull();
    expect(res.missingTables).toBe(true);
    expect(res.mapEntries("zh-CN")).toEqual({ items: [], total: 0 });
  });

  test("missing table error returns preloadedSite verbatim when supplied", async () => {
    const sqlite = createSqliteDb();
    sqlite.exec("DROP TABLE entries");
    const h = createHarness(sqlite);
    const preloadedSite = makePreloadedSite({}, { siteName: "Still Preloaded" });

    const res = await fetchPublishedEntriesBatchFast(h.d1, {
      preloadedSite,
      pagination: { limit: 5 },
    });

    expect(res.site).toBe(preloadedSite);
    expect(res.tag).toBeNull();
    expect(res.missingTables).toBe(true);
    expect(res.mapEntries("en")).toEqual({ items: [], total: 0 });
  });
});

describe("(5) Subquery bind-arg limit, contributor offsets, afterBatch, and variants", () => {
  const boundaryFilter = (argCount: number) => ({
    whereSql: Array.from({ length: argCount }, () => "e.id != ?").join(" AND "),
    whereArgs: Array.from({ length: argCount }, () => -999),
  });

  test("initPageBindArgs.length === 60 (exact boundary) uses pageSubQuery & pageBindArgs in RTT1 only", async () => {
    const sqlite = createSqliteDb();
    addEntry(sqlite, { slug: "one", translations: [{ locale: "en" }] });
    addEntry(sqlite, { slug: "two", translations: [{ locale: "en" }] });
    const h = createHarness(sqlite);

    const contexts: Array<{
      pageSubQuery?: string;
      pageBindArgs?: readonly (string | number)[];
      entryIds?: readonly number[];
      batchCallsAtBuild: number;
    }> = [];
    let parseCalls = 0;
    const contrib: FastBatchContributor = {
      buildFilter: () => boundaryFilter(54),
      buildStatements: (_session, ctx) => {
        contexts.push({
          pageSubQuery: ctx.pageSubQuery,
          pageBindArgs: ctx.pageBindArgs ? [...ctx.pageBindArgs] : undefined,
          entryIds: ctx.entryIds ? [...ctx.entryIds] : undefined,
          batchCallsAtBuild: h.stats.batchCalls,
        });
        return [_session.prepare("SELECT 777 AS subquery_contrib_marker")];
      },
      parseResults: (results, offset) => {
        parseCalls += 1;
        const row = results[offset]?.results?.[0] as Row | undefined;
        expect(row?.subquery_contrib_marker).toBe(777);
        return 1;
      },
    };

    const res = await fetchPublishedEntriesBatchFast(h.d1, {
      contributors: [contrib],
      pagination: { limit: 5, offset: 0, locale: "en" },
    });

    expect(contexts).toHaveLength(1);
    expect(contexts[0]?.batchCallsAtBuild).toBe(0);
    expect(typeof contexts[0]?.pageSubQuery).toBe("string");
    expect(contexts[0]?.pageSubQuery?.length).toBeGreaterThan(0);
    expect(contexts[0]?.entryIds).toBeUndefined();
    expect(contexts[0]?.pageBindArgs).toHaveLength(60);
    expect(contexts[0]?.pageBindArgs?.slice(-2)).toEqual([5, 0]);
    expect(parseCalls).toBe(1);
    expect(res.mapEntries("en").items).toHaveLength(2);
    expect(h.stats.batchCalls).toBe(1);
    expect(h.stats.allCalls).toBe(0);
  });

  test("initPageBindArgs.length === 61 defers contributors to RTT2 with entryIds & mediaUrls in 2 RTTs", async () => {
    const sqlite = createSqliteDb();
    sqlite.exec("UPDATE users SET avatar_url = '/avatar-u.png' WHERE id = 1");
    const id1 = addEntry(sqlite, {
      slug: "one",
      coverImage: "/cover-1.png",
      translations: [{ locale: "en" }],
    });
    const id2 = addEntry(sqlite, { slug: "two", translations: [{ locale: "en" }] });
    const h = createHarness(sqlite);

    const contexts: Array<{
      entryIds?: readonly number[];
      mediaUrls?: readonly string[];
      pageSubQuery?: string;
      batchCallsAtBuild: number;
    }> = [];
    const contrib: FastBatchContributor = {
      buildFilter: () => boundaryFilter(55),
      buildStatements: (session, ctx) => {
        contexts.push({
          entryIds: ctx.entryIds ? [...ctx.entryIds] : undefined,
          mediaUrls: ctx.mediaUrls ? [...ctx.mediaUrls] : undefined,
          pageSubQuery: ctx.pageSubQuery,
          batchCallsAtBuild: h.stats.batchCalls,
        });
        return [
          session.prepare("SELECT 888 AS deferred_a"),
          session.prepare("SELECT 889 AS deferred_b"),
        ];
      },
    };

    const res = await fetchPublishedEntriesBatchFast(h.d1, {
      contributors: [contrib],
      pagination: { limit: 5, offset: 0, locale: "en" },
    });

    expect(contexts).toHaveLength(1);
    expect(contexts[0]?.batchCallsAtBuild).toBe(1);
    expect(contexts[0]?.pageSubQuery).toBeUndefined();
    expect(contexts[0]?.entryIds && new Set(contexts[0].entryIds)).toEqual(new Set([id1, id2]));
    expect(contexts[0]?.entryIds).toHaveLength(2);
    expect(new Set(contexts[0]?.mediaUrls)).toEqual(new Set(["/cover-1.png", "/avatar-u.png"]));
    expect(h.stats.batchCalls).toBe(2);
    expect(h.stats.allCalls).toBe(0);
    expect(res.mapEntries("en").items).toHaveLength(2);
  });

  for (const zeroLikeReturn of [0, undefined]) {
    test(`filter plan rtt1Statements & contributor parseResults advance RTT1 offsets (return ${String(zeroLikeReturn)})`, async () => {
      const sqlite = createSqliteDb();
      addEntry(sqlite, { slug: "p1", translations: [{ locale: "zh-CN" }] });
      const h = createHarness(sqlite);
      const matchedTag: TagDTO = { id: 42, slug: "matched", name: "Matched" };

      const calls: Array<{ kind: string; offset: number; markers: unknown[]; count?: number }> = [];
      const readMarkers = (results: readonly D1Result<unknown>[], offset: number, n: number) =>
        Array.from({ length: n }, (_, i) => {
          const row = results[offset + i]?.results?.[0] as Row | undefined;
          return row?.m;
        });

      const contributors: FastBatchContributor[] = [
        {
          buildFilter: (session) => ({
            whereSql: "",
            whereArgs: [],
            rtt1Statements: [
              session.prepare("SELECT 'fa-0' AS m"),
              session.prepare("SELECT 'fa-1' AS m"),
            ],
            parseRtt1: (results, offset, state) => {
              calls.push({ kind: "parseRtt1", offset, markers: readMarkers(results, offset, 2) });
              state.matchedTag = matchedTag;
              state.extras = { ...(state.extras ?? {}), filterA: true };
              return 2;
            },
          }),
        },
        {
          // Filter plan with rtt1Statements and NO parseRtt1: offsets must still skip its statement.
          buildFilter: (session) => ({
            whereSql: "",
            whereArgs: [],
            rtt1Statements: [session.prepare("SELECT 'fb-0' AS m")],
          }),
        },
        {
          buildStatements: (session) => [
            session.prepare("SELECT 'ca-0' AS m"),
            session.prepare("SELECT 'ca-1' AS m"),
          ],
          parseResults: (results, offset, state, _variants, stmtCount) => {
            calls.push({
              kind: "contribA",
              offset,
              markers: readMarkers(results, offset, 2),
              count: stmtCount,
            });
            state.extras = { ...(state.extras ?? {}), contribA: true };
            return 2; // explicit numeric return count
          },
        },
        {
          buildStatements: (session) => [
            session.prepare("SELECT 'cb-0' AS m"),
            session.prepare("SELECT 'cb-1' AS m"),
          ],
          parseResults: (results, offset, _state, _variants, stmtCount) => {
            calls.push({
              kind: "contribB",
              offset,
              markers: readMarkers(results, offset, 2),
              count: stmtCount,
            });
            return zeroLikeReturn as number; // undefined/0 at runtime falls back to stmtCount (2)
          },
        },
        {
          buildStatements: (session) => [session.prepare("SELECT 'cc-0' AS m")],
          parseResults: (results, offset, state, _variants, stmtCount) => {
            calls.push({
              kind: "contribC",
              offset,
              markers: readMarkers(results, offset, 1),
              count: stmtCount,
            });
            state.extras = { ...(state.extras ?? {}), contribC: true };
            return 1;
          },
        },
      ];

      const res = await fetchPublishedEntriesBatchFast(h.d1, {
        contributors,
        pagination: { limit: 10, locale: "zh-CN" },
      });

      expect(h.stats.batchCalls).toBe(1);
      expect(h.stats.allCalls).toBe(0);
      // Layout without preloadedSite: [site(1), entries(1), count(1), fa(2), fb(1), ca(2), cb(2), cc(1)]
      expect(calls).toEqual([
        { kind: "parseRtt1", offset: 3, markers: ["fa-0", "fa-1"] },
        { kind: "contribA", offset: 6, markers: ["ca-0", "ca-1"], count: 2 },
        { kind: "contribB", offset: 8, markers: ["cb-0", "cb-1"], count: 2 },
        { kind: "contribC", offset: 10, markers: ["cc-0"], count: 1 },
      ]);
      expect(res.tag).toBe(matchedTag);
      expect(res.extras).toEqual({ filterA: true, contribA: true, contribC: true });
    });
  }

  test("RTT2 parseResults offsets skip HTML chunks and handle explicit/0/undefined returns plus 0-stmt contributors", async () => {
    const sqlite = createSqliteDb();
    const ids = addEntriesBulk(
      sqlite,
      [1, 2, 3].map((n) => ({
        slug: `rt-${n}`,
        publishedAt: `2026-03-0${n}T00:00:00.000Z`,
        translations: [{ locale: "zh-CN", html: `<p>html-${n}</p>` }],
      })),
    );
    const h = createHarness(sqlite);

    const calls: Array<{ kind: string; offset: number; markers: unknown[] }> = [];
    const readMarkers = (results: readonly D1Result<unknown>[], offset: number, n: number) =>
      Array.from({ length: n }, (_, i) => {
        const row = results[offset + i]?.results?.[0] as Row | undefined;
        return row?.m;
      });
    const seenBuildCtxs: Array<{ entryIds?: readonly number[] }> = [];

    const contributors: FastBatchContributor[] = [
      {
        buildFilter: () => {
          const whereSql = Array.from({ length: 58 }, () => "e.id > ?").join(" AND ");
          return { whereSql, whereArgs: Array.from({ length: 58 }, () => -100) };
        },
        buildStatements: (session, ctx) => {
          seenBuildCtxs.push({ entryIds: ctx.entryIds ? [...ctx.entryIds] : undefined });
          return [session.prepare("SELECT 'r2-a0' AS m"), session.prepare("SELECT 'r2-a1' AS m")];
        },
        parseResults: (results, offset, _state, _v, count) => {
          calls.push({ kind: "r2a", offset, markers: readMarkers(results, offset, 2) });
          return count ?? 0; // explicit numeric 2
        },
      },
      {
        buildStatements: (session, ctx) => {
          seenBuildCtxs.push({ entryIds: ctx.entryIds ? [...ctx.entryIds] : undefined });
          return [session.prepare("SELECT 'r2-b0' AS m")];
        },
        parseResults: (results, offset) => {
          calls.push({ kind: "r2b", offset, markers: readMarkers(results, offset, 1) });
          return undefined as unknown as number; // runtime undefined exercises ?? count fallback
        },
      },
      {
        buildStatements: (_session, ctx) => {
          seenBuildCtxs.push({ entryIds: ctx.entryIds ? [...ctx.entryIds] : undefined });
          return []; // zero statements must be skipped without offset shift
        },
      },
      {
        buildStatements: (session, ctx) => {
          seenBuildCtxs.push({ entryIds: ctx.entryIds ? [...ctx.entryIds] : undefined });
          return [session.prepare("SELECT 'r2-d0' AS m")];
        },
        parseResults: (results, offset) => {
          calls.push({ kind: "r2d", offset, markers: readMarkers(results, offset, 1) });
          return 0;
        },
      },
    ];

    const res = await fetchPublishedEntriesBatchFast(h.d1, {
      includeHtml: true,
      contributors,
      pagination: { limit: 10 },
    });

    // initPageBindArgs = 1 (type) + 58 (filter) + 2 (limit, offset) = 61 -> contributors in RTT2.
    expect(seenBuildCtxs).toHaveLength(4);
    for (const ctx of seenBuildCtxs) {
      expect(ctx.entryIds && new Set(ctx.entryIds)).toEqual(new Set(ids));
    }
    expect(h.stats.batchCalls).toBe(2);
    expect(h.stats.allCalls).toBe(0);
    // RTT2 results: [htmlChunk(0), r2a(1,2), r2b(3), r2d(4)]
    expect(calls).toEqual([
      { kind: "r2a", offset: 1, markers: ["r2-a0", "r2-a1"] },
      { kind: "r2b", offset: 3, markers: ["r2-b0"] },
      { kind: "r2d", offset: 4, markers: ["r2-d0"] },
    ]);
    expect(res.htmlByEntryLocale?.size).toBe(3);
  });

  test("afterBatch runs via Promise.all with all site/cover/author mediaUrls and skips when mediaUrls empty", async () => {
    const sqlite = createSqliteDb();
    setSiteSetting(sqlite, "site.avatar", "/site-avatar.png");
    setSiteSetting(sqlite, "site.favicon", "/site-favicon.png");
    sqlite.exec("UPDATE users SET avatar_url = '/user-avatar.png' WHERE id = 1");
    addEntry(sqlite, {
      slug: "media-post",
      coverImage: "/cover.png",
      translations: [{ locale: "zh-CN" }],
    });
    const h = createHarness(sqlite);

    let resolveBarrier!: () => void;
    const barrier = new Promise<void>((resolveFn) => {
      resolveBarrier = resolveFn;
    });
    let started = 0;
    const capturedMedia: string[][] = [];
    const makeContrib = (key: string): FastBatchContributor => ({
      afterBatch: async (_session, ctx, state: FastBatchState) => {
        capturedMedia.push([...ctx.mediaUrls]);
        started += 1;
        if (started === 2) resolveBarrier();
        await barrier; // resolves only if BOTH afterBatch calls started before awaiting -> Promise.all
        state.extras = { ...(state.extras ?? {}), [key]: true };
      },
    });

    const res = await fetchPublishedEntriesBatchFast(h.d1, {
      contributors: [makeContrib("first"), makeContrib("second")],
      pagination: { limit: 5 },
    });

    expect(capturedMedia).toHaveLength(2);
    const expectedUrls = new Set([
      "/site-avatar.png",
      "/site-favicon.png",
      "/cover.png",
      "/user-avatar.png",
    ]);
    for (const urls of capturedMedia) {
      expect(urls).toHaveLength(4);
      expect(new Set(urls)).toEqual(expectedUrls);
    }
    expect(res.extras).toEqual({ first: true, second: true });

    // Empty mediaUrls: no site avatar/favicon in settings and entry has neither cover nor author avatar.
    const emptySqlite = createSqliteDb();
    addEntry(emptySqlite, { slug: "bare", translations: [{ locale: "zh-CN" }] });
    const emptyH = createHarness(emptySqlite);
    let emptyAfterCalls = 0;
    await fetchPublishedEntriesBatchFast(emptyH.d1, {
      contributors: [
        {
          afterBatch: async () => {
            emptyAfterCalls += 1;
          },
        },
      ],
      pagination: { limit: 5 },
    });
    expect(emptyAfterCalls).toBe(0);
  });

  test("afterBatch isolates missing-table errors per contributor and propagates other errors", async () => {
    const sqlite = createSqliteDb();
    addEntry(sqlite, {
      slug: "after-batch-isolate",
      coverImage: "/cover.png",
      translations: [{ locale: "zh-CN", title: "Visible" }],
    });
    const h = createHarness(sqlite);
    const origWarn = console.warn;
    console.warn = () => {};
    try {
      const ok = await fetchPublishedEntriesBatchFast(h.d1, {
        contributors: [
          {
            afterBatch: async () => {
              throw new Error("D1_ERROR: no such table: media_variants");
            },
          },
          {
            afterBatch: async (_session, _ctx, state) => {
              state.extras = { survived: true };
            },
          },
        ],
        pagination: { limit: 5 },
      });
      expect(ok.mapEntries("zh-CN").items).toHaveLength(1);
      expect(ok.extras).toEqual({ survived: true });

      await expect(
        fetchPublishedEntriesBatchFast(h.d1, {
          contributors: [
            {
              afterBatch: async () => {
                throw new Error("D1_ERROR: database is locked");
              },
            },
          ],
          pagination: { limit: 5 },
        }),
      ).rejects.toThrow("D1_ERROR: database is locked");
    } finally {
      console.warn = origWarn;
    }
  });

  test("contributor-set variantsByUrl rewrites site siteAvatar/siteFavicon URLs", async () => {
    const sqlite = createSqliteDb();
    const rawAvatar = "https://img.test/original-avatar.png";
    const rawFavicon = "https://img.test/original-favicon.png";
    setSiteSetting(sqlite, "site.avatar", rawAvatar);
    setSiteSetting(sqlite, "site.favicon", rawFavicon);
    addEntry(sqlite, { slug: "has-site", translations: [{ locale: "zh-CN" }] });
    const h = createHarness(sqlite);

    const variantAvatar = "https://img.test/avatar-variant-xs.webp";
    const variantFavicon = "https://img.test/favicon-variant-xs.webp";
    const variants = new Map<string, MediaVariantDTO[]>([
      [rawAvatar, [makeVariant({ url: variantAvatar, width: 160 })]],
      [rawFavicon, [makeVariant({ url: variantFavicon, width: 200 })]],
    ]);
    const contrib: FastBatchContributor = {
      afterBatch: async (_session, _ctx, state) => {
        state.variantsByUrl = variants;
      },
    };

    const res = await fetchPublishedEntriesBatchFast(h.d1, {
      contributors: [contrib],
      pagination: { limit: 5 },
    });

    expect(res.site.siteAvatar).toBe(variantAvatar);
    expect(res.site.siteFavicon).toBe(variantFavicon);
  });
});

describe("(6) Pagination clamping, visibility, ordering, and re-exports", () => {
  test("limit <= 0 clamps to 1 and offset < 0 clamps to 0", async () => {
    const sqlite = createSqliteDb();
    addEntry(sqlite, {
      slug: "newest",
      publishedAt: "2026-03-01T00:00:00.000Z",
      translations: [{ locale: "zh-CN" }],
    });
    addEntry(sqlite, {
      slug: "middle",
      publishedAt: "2026-02-01T00:00:00.000Z",
      translations: [{ locale: "zh-CN" }],
    });
    addEntry(sqlite, {
      slug: "oldest",
      publishedAt: "2026-01-01T00:00:00.000Z",
      translations: [{ locale: "zh-CN" }],
    });
    const h = createHarness(sqlite);

    const zeroLimit = await fetchPublishedEntriesBatchFast(h.d1, { pagination: { limit: 0 } });
    const negLimit = await fetchPublishedEntriesBatchFast(h.d1, { pagination: { limit: -5 } });
    const negOffset = await fetchPublishedEntriesBatchFast(h.d1, {
      pagination: { limit: 2, offset: -20 },
    });

    expect(zeroLimit.mapEntries("zh-CN").items).toHaveLength(1);
    expect(slugsOf(zeroLimit.mapEntries("zh-CN").items)).toEqual(["newest"]);
    expect(negLimit.mapEntries("zh-CN").items).toHaveLength(1);
    expect(slugsOf(negOffset.mapEntries("zh-CN").items)).toEqual(["newest", "middle"]);
  });

  test("entryRows empty with offset === 0 forces sqlTotal = 0, while non-zero offset keeps count total", async () => {
    const sqlite = createSqliteDb();
    addEntry(sqlite, { slug: "exists", translations: [{ locale: "zh-CN" }] });
    const h = createHarness(sqlite);
    const noMatchPlan: FastBatchContributor = {
      buildFilter: () => ({ whereSql: "e.id = ?", whereArgs: [999999] }),
    };
    h.setBatchResultMapper((results) =>
      results.map((r) => {
        const first = r.results?.[0] as Row | undefined;
        if (first && typeof first.total === "number") {
          return { ...r, results: [{ total: 37 }] };
        }
        return r;
      }),
    );

    const atZero = await fetchPublishedEntriesBatchFast(h.d1, {
      contributors: [noMatchPlan],
      pagination: { limit: 10, offset: 0 },
    });
    const beyondZero = await fetchPublishedEntriesBatchFast(h.d1, {
      contributors: [noMatchPlan],
      pagination: { limit: 10, offset: 5 },
    });

    expect(atZero.mapEntries("zh-CN")).toEqual({ items: [], total: 0 });
    expect(beyondZero.mapEntries("zh-CN").items).toEqual([]);
    expect(beyondZero.mapEntries("zh-CN").total).toBe(37);
  });

  test('type: "page" isolates from "post" and listed=0, non-published status, future dates are excluded', async () => {
    const sqlite = createSqliteDb();
    addEntry(sqlite, { slug: "public-post", translations: [{ locale: "zh-CN" }] });
    addEntry(sqlite, {
      slug: "public-page",
      type: "page",
      translations: [{ locale: "zh-CN" }],
    });
    addEntry(sqlite, {
      slug: "unlisted",
      listed: 0,
      translations: [{ locale: "zh-CN" }],
    });
    addEntry(sqlite, {
      slug: "draft",
      status: "draft",
      translations: [{ locale: "zh-CN" }],
    });
    addEntry(sqlite, {
      slug: "archived",
      status: "archived",
      translations: [{ locale: "zh-CN" }],
    });
    addEntry(sqlite, {
      slug: "future",
      publishedAt: "2999-01-01T00:00:00.000Z",
      translations: [{ locale: "zh-CN" }],
    });
    addEntry(sqlite, {
      slug: "null-date-post",
      publishedAt: null,
      translations: [{ locale: "zh-CN" }],
    });
    const h = createHarness(sqlite);

    const posts = await fetchPublishedEntriesBatchFast(h.d1, { pagination: { limit: 50 } });
    const explicitPosts = await fetchPublishedEntriesBatchFast(h.d1, {
      type: "post",
      pagination: { limit: 50 },
    });
    const pages = await fetchPublishedEntriesBatchFast(h.d1, {
      type: "page",
      pagination: { limit: 50 },
    });

    expect(slugsOf(posts.mapEntries("zh-CN").items).sort()).toEqual([
      "null-date-post",
      "public-post",
    ]);
    expect(slugsOf(explicitPosts.mapEntries("zh-CN").items).sort()).toEqual([
      "null-date-post",
      "public-post",
    ]);
    expect(slugsOf(pages.mapEntries("zh-CN").items)).toEqual(["public-page"]);
  });

  test("pinned entries order by pinned DESC, pinned_at DESC, published_at DESC, id DESC", async () => {
    const sqlite = createSqliteDb();
    const rows: Array<[string, number, string | null, string]> = [
      ["id1", 1, "2026-03-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z"],
      ["id2", 1, "2026-05-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z"],
      ["id3", 1, "2026-03-01T00:00:00.000Z", "2026-04-01T00:00:00.000Z"],
      ["id4", 1, "2026-05-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z"],
      ["id5", 0, null, "2026-06-01T00:00:00.000Z"],
    ];
    const ids = rows.map(([slug, pinned, pinnedAt, publishedAt]) =>
      addEntry(sqlite, {
        slug,
        pinned,
        pinnedAt,
        publishedAt,
        translations: [{ locale: "zh-CN" }],
      }),
    );
    const h = createHarness(sqlite);

    const res = await fetchPublishedEntriesBatchFast(h.d1, { pagination: { limit: 20 } });
    expect(res.mapEntries("zh-CN").items.map((i) => i.id)).toEqual([
      ids[3]!,
      ids[1]!,
      ids[2]!,
      ids[0]!,
      ids[4]!,
    ]);
  });

  test("re-exported helpers strictly equal those from fast-reader/entry-rows.ts", () => {
    expect(entriesExports.formatAutoExcerpt).toBe(entryRowsExports.formatAutoExcerpt);
    expect(entriesExports.isMissingAllowRawHtmlColumnError).toBe(
      entryRowsExports.isMissingAllowRawHtmlColumnError,
    );
    expect(entriesExports.isMissingPasswordColumnError).toBe(
      entryRowsExports.isMissingPasswordColumnError,
    );
    expect(entriesExports.isMissingPasswordHintColumnError).toBe(
      entryRowsExports.isMissingPasswordHintColumnError,
    );
    expect(entriesExports.isMissingPinnedAtColumnError).toBe(
      entryRowsExports.isMissingPinnedAtColumnError,
    );
    expect(entriesExports.PUBLIC_ENTRY_LISTED_SQL).toBe(entryRowsExports.PUBLIC_ENTRY_LISTED_SQL);
    expect(entriesExports.PUBLIC_ENTRY_VIEWABLE_SQL).toBe(
      entryRowsExports.PUBLIC_ENTRY_VIEWABLE_SQL,
    );
    expect(entriesExports.SQL_NOW_UTC).toBe(entryRowsExports.SQL_NOW_UTC);
  });

  test("mapEntries supports pageOverride slicing while preserving total", async () => {
    const sqlite = createSqliteDb();
    const h = createHarness(sqlite);
    for (let i = 1; i <= 5; i += 1) {
      addEntry(sqlite, {
        slug: `page-slice-${i}`,
        publishedAt: `2026-01-0${i}T00:00:00.000Z`,
        translations: [{ locale: "zh-CN", title: `Title ${i}` }],
      });
    }
    const res = await fetchPublishedEntriesBatchFast(h.d1, { includeHtml: false });
    const sliced = res.mapEntries("zh-CN", { limit: 2, offset: 1 });
    expect(sliced.total).toBe(5);
    expect(sliced.items.map((item) => item.slug)).toEqual(["page-slice-4", "page-slice-3"]);
  });
});

describe("(7) Contributor missing-table fault isolation", () => {
  const boundaryFilter = (argCount: number) => ({
    whereSql: Array.from({ length: argCount }, () => "e.id != ?").join(" AND "),
    whereArgs: Array.from({ length: argCount }, () => -999),
  });

  test("canUseSubQuery=true isolates unmigrated plugin contributor while preserving items and healthy contributor data", async () => {
    const sqlite = createSqliteDb();
    addEntry(sqlite, { slug: "p1", translations: [{ locale: "en", title: "Post 1" }] });
    addEntry(sqlite, { slug: "p2", translations: [{ locale: "en", title: "Post 2" }] });
    const h = createHarness(sqlite);
    const warnings: unknown[][] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args);
    };
    try {
      let failingParsed = false;
      const res = await fetchPublishedEntriesBatchFast(h.d1, {
        pagination: { limit: 10, offset: 0, locale: "en" },
        contributors: [
          {
            buildStatements: (session) => [session.prepare("SELECT 'ok-rtt1' AS marker")],
            parseResults: (results, offset, state) => {
              expect(offset).toBe(0);
              const marker = (results[offset]?.results?.[0] as Row | undefined)?.marker;
              state.extras = { ...(state.extras ?? {}), healthy: marker };
              return 1;
            },
          },
          {
            buildStatements: (session) => [
              session.prepare("SELECT * FROM comment_client_meta WHERE entry_id = 1"),
            ],
            parseResults: () => {
              failingParsed = true;
              return 1;
            },
          },
        ],
      });

      const mapped = res.mapEntries("en");
      expect(mapped.total).toBe(2);
      expect(slugsOf(mapped.items).sort()).toEqual(["p1", "p2"]);
      expect(res.extras).toEqual({ healthy: "ok-rtt1" });
      expect(failingParsed).toBe(false);
      expect(warnings.length).toBeGreaterThanOrEqual(1);
    } finally {
      console.warn = origWarn;
    }
  });

  test("canUseSubQuery=false isolates unmigrated plugin contributor while preserving HTML, items, and healthy contributor data", async () => {
    const sqlite = createSqliteDb();
    const id1 = addEntry(sqlite, {
      slug: "d1",
      translations: [{ locale: "zh-CN", html: "<p>HTML 1</p>" }],
    });
    const id2 = addEntry(sqlite, {
      slug: "d2",
      translations: [{ locale: "zh-CN", html: "<p>HTML 2</p>" }],
    });
    const h = createHarness(sqlite);
    const warnings: unknown[][] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args);
    };
    try {
      let failingParsed = false;
      const res = await fetchPublishedEntriesBatchFast(h.d1, {
        includeHtml: true,
        pagination: { limit: 10, offset: 0 },
        contributors: [
          {
            buildFilter: () => boundaryFilter(60),
            buildStatements: (session) => [
              session.prepare("SELECT 'ok-rtt2-a' AS marker"),
              session.prepare("SELECT 'ok-rtt2-b' AS marker"),
            ],
            parseResults: (results, offset, state) => {
              expect(offset).toBe(0);
              const markerA = (results[0]?.results?.[0] as Row | undefined)?.marker;
              const markerB = (results[1]?.results?.[0] as Row | undefined)?.marker;
              state.extras = { ...(state.extras ?? {}), healthy: [markerA, markerB] };
              return 2;
            },
          },
          {
            buildStatements: (session) => [
              session.prepare("SELECT * FROM entry_custom_fields WHERE entry_id = 1"),
            ],
            parseResults: () => {
              failingParsed = true;
              return 1;
            },
          },
        ],
      });

      const mapped = res.mapEntries("zh-CN");
      expect(mapped.total).toBe(2);
      expect(slugsOf(mapped.items).sort()).toEqual(["d1", "d2"]);
      expect(res.htmlByEntryLocale?.get(`${id1}:zh-CN`)).toBe("<p>HTML 1</p>");
      expect(res.htmlByEntryLocale?.get(`${id2}:zh-CN`)).toBe("<p>HTML 2</p>");
      expect(res.extras).toEqual({ healthy: ["ok-rtt2-a", "ok-rtt2-b"] });
      expect(failingParsed).toBe(false);
      expect(warnings.length).toBeGreaterThanOrEqual(1);
    } finally {
      console.warn = origWarn;
    }
  });

  test("core entries table missing still returns missingTables:true even with contributors", async () => {
    const sqlite = createSqliteDb();
    sqlite.exec("DROP TABLE entries");
    const h = createHarness(sqlite);
    const res = await fetchPublishedEntriesBatchFast(h.d1, {
      pagination: { limit: 10 },
      contributors: [{ buildStatements: (session) => [session.prepare("SELECT 1 AS ok")] }],
    });
    expect(res.missingTables).toBe(true);
    expect(res.mapEntries("zh-CN")).toEqual({ items: [], total: 0 });
  });

  test("non-missing-table error from a contributor still rejects in both canUseSubQuery paths", async () => {
    const sqlite = createSqliteDb();
    addEntry(sqlite, { slug: "p1", translations: [{ locale: "en" }] });
    const h = createHarness(sqlite);
    const origWarn = console.warn;
    console.warn = () => {};
    try {
      const brokenStmt: D1PreparedStatement = {
        bind() {
          return brokenStmt;
        },
        async all() {
          throw new Error("D1_ERROR: database is locked");
        },
        async first() {
          throw new Error("D1_ERROR: database is locked");
        },
        async run() {
          throw new Error("D1_ERROR: database is locked");
        },
      } as unknown as D1PreparedStatement;

      await expect(
        fetchPublishedEntriesBatchFast(h.d1, {
          pagination: { limit: 10, offset: 0, locale: "en" },
          contributors: [
            {
              buildStatements: (session) => [
                session.prepare("SELECT * FROM comment_client_meta WHERE entry_id = 1"),
              ],
            },
            { buildStatements: () => [brokenStmt] },
          ],
        }),
      ).rejects.toThrow("D1_ERROR: database is locked");

      await expect(
        fetchPublishedEntriesBatchFast(h.d1, {
          pagination: { limit: 10, offset: 0, locale: "en" },
          contributors: [
            {
              buildFilter: () => boundaryFilter(60),
              buildStatements: (session) => [
                session.prepare("SELECT * FROM entry_custom_fields WHERE entry_id = 1"),
              ],
            },
            { buildStatements: () => [brokenStmt] },
          ],
        }),
      ).rejects.toThrow("D1_ERROR: database is locked");
    } finally {
      console.warn = origWarn;
    }
  });

  test("core missing required column does not drop contributors or retry (1 batch call) and preserves outer missingTables fallback", async () => {
    const sqlite = createSqliteDb();
    addEntry(sqlite, { slug: "p1", translations: [{ locale: "en" }] });
    const h = createHarness(sqlite);
    h.setBatchError(new Error("D1_ERROR: no such column: e.slug"));

    const res = await fetchPublishedEntriesBatchFast(h.d1, {
      pagination: { limit: 10, offset: 0, locale: "en" },
      contributors: [{ buildStatements: (session) => [session.prepare("SELECT 1 AS ok")] }],
    });
    expect(h.stats.batchCalls).toBe(1);
    expect(res.missingTables).toBe(true);
    expect(res.mapEntries("en")).toEqual({ items: [], total: 0 });
  });
});
