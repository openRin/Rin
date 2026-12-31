import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
  MediaBlurHashLookup,
  MediaVariantDTO,
  PublicSiteConfig,
  SupportedLocale,
} from "@openrin/contracts/lite";
import { DEFAULT_PUBLIC_SITE_CONFIG } from "@openrin/core";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import type { CategorySummaryDTO, CommentDTO, TagDTO } from "../contracts/index.ts";
import type { FastBatchContributor, FastBatchState } from "../fast-reader/entries.ts";
import { fetchEntryPageFast } from "../fast-reader/entry-detail.ts";

const MIGRATIONS_DIR = resolve(import.meta.dir, "../../../../migrations");
const BLOG_SCHEMA_MIGRATIONS = [
  "0000_init.sql",
  "0001_moment_translations.sql",
  "0002_entry_translation_order.sql",
  "0011_entry_password.sql",
  "0012_entry_pinned_at.sql",
  "0017_entry_raw_html.sql",
];

const DEFAULT_I18N = {
  defaultLocale: "zh-CN",
  enabledLocales: ["zh-CN", "en"],
  showUntranslatedInList: true,
};

type Row = Record<string, unknown>;
type BatchResults = D1Result<unknown>[];
type PageResult = Awaited<ReturnType<typeof fetchEntryPageFast>>;

interface SeedTranslation {
  locale: string;
  title?: string;
  summary?: string;
  aiSummary?: string | null;
  md?: string;
  html?: string;
  plainText?: string;
  tocJson?: string | null;
  featuresJson?: string | null;
  renderVersion?: number;
  renderMode?: string;
  sortOrder?: number;
}

interface SeedEntryInput {
  slug: string;
  type?: string;
  status?: string;
  listed?: number;
  pinned?: number;
  publishedAt?: string | null;
  coverImage?: string | null;
  passwordHash?: string | null;
  passwordHint?: string | null;
  allowRawHtml?: number;
  authorId?: number;
  translations: SeedTranslation[];
}

interface Harness {
  d1: D1Database;
  sqlite: Database;
  stats: {
    batchCalls: number;
    allCalls: number;
    withSessionCalls: number;
    batchSizes: number[];
  };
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
  sqlite
    .prepare(
      "INSERT OR REPLACE INTO site_settings (key, value_json, is_public) VALUES ('i18n.config', ?, 1)",
    )
    .run(JSON.stringify(i18n));
  return sqlite;
}

function addEntry(sqlite: Database, input: SeedEntryInput): number {
  const now = "2026-01-01T00:00:00.000Z";
  const authorId = input.authorId ?? 1;
  const publishedAt = input.publishedAt === undefined ? now : input.publishedAt;
  const res = sqlite
    .prepare(
      `INSERT INTO entries (slug, type, status, author_id, cover_image, pinned, listed, password_hash, password_hint, allow_raw_html, published_at, created_at, updated_at)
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
      input.passwordHash ?? null,
      input.passwordHint ?? null,
      input.allowRawHtml ?? 0,
      publishedAt,
      now,
      now,
    );
  const entryId = Number(res.lastInsertRowid);
  const insTr = sqlite.prepare(
    `INSERT INTO entry_translations (entry_id, locale, title, summary, ai_summary, content_md, rendered_html, toc_json, features_json, render_version, render_mode, plain_text, sort_order, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  input.translations.forEach((tr, idx) => {
    insTr.run(
      entryId,
      tr.locale,
      tr.title ?? input.slug,
      tr.summary ?? "",
      tr.aiSummary === undefined ? null : tr.aiSummary,
      tr.md ?? `md-${input.slug}-${tr.locale}`,
      tr.html ?? `<p>${input.slug}-${tr.locale}</p>`,
      tr.tocJson === undefined ? "[]" : tr.tocJson,
      tr.featuresJson === undefined
        ? '{"hasCode":false,"hasMath":false,"hasMermaid":false,"hasImages":false}'
        : tr.featuresJson,
      tr.renderVersion ?? 1,
      tr.renderMode ?? "edge-fallback",
      tr.plainText ?? "plain body",
      tr.sortOrder ?? idx,
      now,
    );
  });
  return entryId;
}

function createHarness(sqlite: Database): Harness {
  const stats = { batchCalls: 0, allCalls: 0, withSessionCalls: 0, batchSizes: [] as number[] };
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
    getBookmark: () => "entry-detail-invariant-bookmark",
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

function mustBuilt(res: PageResult, locale: SupportedLocale = "zh-CN") {
  const built = res.buildEntry(locale);
  if (!built) throw new Error("Expected buildEntry to return a non-null result");
  return built;
}

function rewriteEntryTranslationsJson(
  results: BatchResults,
  mutate: (rows: Row[]) => Row[],
): BatchResults {
  return results.map((r) => ({
    ...r,
    results: r.results.map((raw) => {
      const row = raw as Row;
      if (typeof row._translations_json !== "string") return row;
      const parsed = JSON.parse(row._translations_json) as Row[];
      return { ...row, _translations_json: JSON.stringify(mutate(parsed)) };
    }),
  }));
}

describe("Track 1 — Spec & Invariant Tests", () => {
  describe("visibility, lookup, and type filtering", () => {
    test("buildEntry returns null for missing, draft, archived, future, and 0-translation entries; listed=0 stays viewable by slug and id", async () => {
      const sqlite = createSqliteDb();
      const listedZeroId = addEntry(sqlite, {
        slug: "unlisted-post",
        listed: 0,
        translations: [{ locale: "zh-CN" }],
      });
      addEntry(sqlite, {
        slug: "draft-post",
        status: "draft",
        translations: [{ locale: "zh-CN" }],
      });
      addEntry(sqlite, {
        slug: "archived-post",
        status: "archived",
        translations: [{ locale: "zh-CN" }],
      });
      addEntry(sqlite, {
        slug: "future-post",
        publishedAt: "2999-01-01T00:00:00.000Z",
        translations: [{ locale: "zh-CN" }],
      });
      addEntry(sqlite, { slug: "empty-tr", translations: [] });
      addEntry(sqlite, {
        slug: "null-date",
        publishedAt: null,
        translations: [{ locale: "zh-CN" }],
      });
      const h = createHarness(sqlite);

      for (const missing of [
        "no-such-slug",
        "draft-post",
        "archived-post",
        "future-post",
        "empty-tr",
      ]) {
        const res = await fetchEntryPageFast(h.d1, missing);
        expect(res.buildEntry("zh-CN")).toBeNull();
      }

      const unlistedBySlug = mustBuilt(await fetchEntryPageFast(h.d1, "unlisted-post")).entry;
      expect(unlistedBySlug.id).toBe(listedZeroId);
      expect(unlistedBySlug.listed).toBe(false);

      const unlistedById = mustBuilt(await fetchEntryPageFast(h.d1, String(listedZeroId))).entry;
      expect(unlistedById.id).toBe(listedZeroId);
      expect(unlistedById.slug).toBe("unlisted-post");

      expect(mustBuilt(await fetchEntryPageFast(h.d1, "null-date")).entry.publishedAt).toBeNull();
    });

    test("exact slug beats numeric id; numeric id works when no slug collision; non-canonical numeric strings match only slug", async () => {
      const sqlite = createSqliteDb();
      const alphaId = addEntry(sqlite, { slug: "alpha", translations: [{ locale: "zh-CN" }] });
      expect(alphaId).toBe(1);
      const numericSlugId = addEntry(sqlite, { slug: "1", translations: [{ locale: "zh-CN" }] });
      expect(numericSlugId).toBe(2);
      const gammaId = addEntry(sqlite, { slug: "gamma", translations: [{ locale: "zh-CN" }] });
      expect(gammaId).toBe(3);
      const h = createHarness(sqlite);

      expect(mustBuilt(await fetchEntryPageFast(h.d1, "1")).entry.slug).toBe("1");
      expect(mustBuilt(await fetchEntryPageFast(h.d1, "alpha")).entry.id).toBe(alphaId);
      expect(mustBuilt(await fetchEntryPageFast(h.d1, "3")).entry.slug).toBe("gamma");
      expect(mustBuilt(await fetchEntryPageFast(h.d1, "2")).entry.slug).toBe("1");

      for (const nonCanonical of ["0", "01", "-1", "9007199254740993"]) {
        const res = await fetchEntryPageFast(h.d1, nonCanonical);
        expect(res.buildEntry("zh-CN")).toBeNull();
      }

      for (const nonCanonical of ["0", "01", "-1", "9007199254740993"]) {
        const id = addEntry(sqlite, { slug: nonCanonical, translations: [{ locale: "zh-CN" }] });
        const entry = mustBuilt(await fetchEntryPageFast(h.d1, nonCanonical)).entry;
        expect(entry.slug).toBe(nonCanonical);
        expect(entry.id).toBe(id);
      }
    });

    test("options.type post and page filter strictly for slug and numeric id lookups", async () => {
      const sqlite = createSqliteDb();
      const postId = addEntry(sqlite, {
        slug: "a-post",
        type: "post",
        translations: [{ locale: "zh-CN" }],
      });
      const pageId = addEntry(sqlite, {
        slug: "a-page",
        type: "page",
        translations: [{ locale: "zh-CN" }],
      });
      const h = createHarness(sqlite);

      expect(
        (await fetchEntryPageFast(h.d1, "a-page", undefined, { type: "post" })).buildEntry("zh-CN"),
      ).toBeNull();
      expect(
        (await fetchEntryPageFast(h.d1, "a-post", undefined, { type: "page" })).buildEntry("zh-CN"),
      ).toBeNull();
      expect(
        (await fetchEntryPageFast(h.d1, String(pageId), undefined, { type: "post" })).buildEntry(
          "zh-CN",
        ),
      ).toBeNull();
      expect(
        (await fetchEntryPageFast(h.d1, String(postId), undefined, { type: "page" })).buildEntry(
          "zh-CN",
        ),
      ).toBeNull();

      expect(
        mustBuilt(await fetchEntryPageFast(h.d1, "a-post", undefined, { type: "post" })).entry.type,
      ).toBe("post");
      expect(
        mustBuilt(await fetchEntryPageFast(h.d1, "a-page", undefined, { type: "page" })).entry.type,
      ).toBe("page");
      expect(
        mustBuilt(await fetchEntryPageFast(h.d1, String(pageId), undefined, { type: "page" })).entry
          .id,
      ).toBe(pageId);
      expect(
        mustBuilt(await fetchEntryPageFast(h.d1, String(postId), undefined, { type: "post" })).entry
          .id,
      ).toBe(postId);
      expect(mustBuilt(await fetchEntryPageFast(h.d1, "a-page")).entry.id).toBe(pageId);
    });
  });

  describe("locale selection, fallback, and gateLocale", () => {
    test("exact locale wins, else first translation by (sort_order ASC, id ASC) fallback with accurate locale metadata", async () => {
      const sqlite = createSqliteDb();
      addEntry(sqlite, {
        slug: "i18n-post",
        translations: [
          { locale: "ja", title: "JA", sortOrder: 2 },
          { locale: "zh-CN", title: "ZH", sortOrder: 0 },
          { locale: "en", title: "EN", sortOrder: 0 },
        ],
      });
      const h = createHarness(sqlite);
      const res = await fetchEntryPageFast(h.d1, "i18n-post");

      // Insertion order: ja(id=1, sort=2), zh-CN(id=2, sort=0), en(id=3, sort=0).
      // Ordered by (sort_order, id): zh-CN(id=2), en(id=3), ja(id=1).
      const exact = mustBuilt(res, "ja").entry;
      expect(exact.locale).toBe("ja");
      expect(exact.title).toBe("JA");
      expect(exact.requestedLocale).toBe("ja");
      expect(exact.isFallbackLocale).toBe(false);
      expect(exact.availableLocales).toEqual(["zh-CN", "en", "ja"]);

      const fallback = mustBuilt(res, "zh-TW").entry;
      expect(fallback.locale).toBe("zh-CN");
      expect(fallback.title).toBe("ZH");
      expect(fallback.requestedLocale).toBe("zh-TW");
      expect(fallback.isFallbackLocale).toBe(true);
      expect(fallback.availableLocales).toEqual(["zh-CN", "en", "ja"]);
    });

    test("fallback tie-break by id ASC when sort_order ties", async () => {
      const sqlite = createSqliteDb();
      addEntry(sqlite, {
        slug: "tie-post",
        translations: [
          { locale: "en", title: "EN", sortOrder: 5 },
          { locale: "zh-CN", title: "ZH", sortOrder: 5 },
        ],
      });
      // Give en a higher sort_order via SQL, then set equal sort_order manually in reverse insert order:
      sqlite.exec("UPDATE entry_translations SET sort_order = 0");
      const h = createHarness(sqlite);
      const fallback = mustBuilt(await fetchEntryPageFast(h.d1, "tie-post"), "zh-TW").entry;
      expect(fallback.locale).toBe("en");
      expect(fallback.availableLocales).toEqual(["en", "zh-CN"]);
    });

    test("gateLocale exposes title/summary/aiSummary/metadata for all locales while gating inactive non-default bodies", async () => {
      const sqlite = createSqliteDb();
      addEntry(sqlite, {
        slug: "gated",
        translations: [
          {
            locale: "zh-CN",
            title: "标题",
            summary: "摘要-ZH",
            aiSummary: "AI-ZH",
            md: "MD-ZH",
            html: "<p>BODY-ZH</p>",
            tocJson: '[{"id":"a","text":"T","depth":2}]',
            featuresJson: '{"hasCode":true,"hasMath":false,"hasMermaid":false,"hasImages":true}',
            sortOrder: 0,
          },
          {
            locale: "en",
            title: "Title EN",
            summary: "Summary EN",
            aiSummary: "AI-EN",
            md: "MD-EN",
            html: "<p>BODY-EN</p>",
            tocJson: '[{"id":"b","text":"U","depth":3}]',
            featuresJson: '{"hasCode":false,"hasMath":true,"hasMermaid":false,"hasImages":false}',
            sortOrder: 1,
          },
          {
            locale: "ja",
            title: "タイトルJA",
            summary: "概要JA",
            aiSummary: "AI-JA",
            md: "MD-JA",
            html: "<p>BODY-JA</p>",
            plainText: "日本語の本文テキストです",
            tocJson: '[{"id":"c","text":"TJA","depth":4}]',
            featuresJson: '{"hasCode":false,"hasMath":false,"hasMermaid":true,"hasImages":true}',
            sortOrder: 2,
          },
        ],
      });
      const h = createHarness(sqlite);
      const res = await fetchEntryPageFast(h.d1, "gated", undefined, { locale: "en" });

      const en = mustBuilt(res, "en").entry;
      expect(en.locale).toBe("en");
      expect(en.contentMd).toBe("MD-EN");
      expect(en.renderedHtml).toBe("<p>BODY-EN</p>");
      expect(en.isFallbackLocale).toBe(false);

      const ja = mustBuilt(res, "ja").entry;
      expect(ja.locale).toBe("ja");
      expect(ja.title).toBe("タイトルJA");
      expect(ja.summary).toBe("概要JA");
      expect(ja.aiSummary).toBe("AI-JA");
      expect(ja.toc).toEqual([{ id: "c", text: "TJA", depth: 4 }]);
      expect(ja.features).toEqual({
        hasCode: false,
        hasMath: false,
        hasMermaid: true,
        hasImages: true,
      });
      expect(ja.readingTimeMinutes).toBeGreaterThanOrEqual(1);
      expect(ja.availableLocales).toEqual(["zh-CN", "en", "ja"]);
      expect(ja.contentMd).toBe("");
      expect(ja.renderedHtml).toBe("");

      const zhDefault = mustBuilt(res, "zh-CN").entry;
      expect(zhDefault.contentMd).toBe("MD-ZH");
      expect(zhDefault.renderedHtml).toBe("<p>BODY-ZH</p>");
      expect(zhDefault.toc).toEqual([{ id: "a", text: "T", depth: 2 }]);
      expect(zhDefault.features).toEqual({
        hasCode: true,
        hasMath: false,
        hasMermaid: false,
        hasImages: true,
      });

      const fallbackToDefault = mustBuilt(res, "zh-TW").entry;
      expect(fallbackToDefault.locale).toBe("zh-CN");
      expect(fallbackToDefault.contentMd).toBe("MD-ZH");
      expect(fallbackToDefault.renderedHtml).toBe("<p>BODY-ZH</p>");
    });

    test("includeContentMd: false produces empty contentMd without affecting renderedHtml", async () => {
      const sqlite = createSqliteDb();
      addEntry(sqlite, {
        slug: "no-md",
        translations: [
          { locale: "zh-CN", md: "MD-ZH", html: "<p>HTML-ZH</p>" },
          { locale: "en", md: "MD-EN", html: "<p>HTML-EN</p>" },
        ],
      });
      const h = createHarness(sqlite);
      const res = await fetchEntryPageFast(h.d1, "no-md", undefined, { includeContentMd: false });

      expect(mustBuilt(res, "zh-CN").entry.contentMd).toBe("");
      expect(mustBuilt(res, "zh-CN").entry.renderedHtml).toBe("<p>HTML-ZH</p>");
      expect(mustBuilt(res, "en").entry.contentMd).toBe("");
      expect(mustBuilt(res, "en").entry.renderedHtml).toBe("<p>HTML-EN</p>");
    });
  });

  describe("password protection and redaction", () => {
    test("protected entry redacts sensitive fields, omits pluginMeta, and keeps body image URLs out of afterBatch", async () => {
      const sqlite = createSqliteDb();
      sqlite.exec("UPDATE users SET avatar_url = '/author-avatar.png' WHERE id = 1");
      addEntry(sqlite, {
        slug: "secret",
        passwordHash: "$scrypt$hash",
        passwordHint: "hint text",
        coverImage: "/secret-cover.png",
        translations: [
          {
            locale: "zh-CN",
            summary: "SECRET SUMMARY",
            aiSummary: "SECRET AI",
            md: "SECRET MD",
            html: '<p>SECRET HTML</p><img src="/blob/secret-body-zh.png">',
            plainText: "secret body text that is long enough to estimate",
            tocJson: '[{"id":"s","text":"Secret","depth":2}]',
            featuresJson: '{"hasCode":true,"hasMath":true,"hasMermaid":true,"hasImages":true}',
            sortOrder: 0,
          },
          {
            locale: "en",
            summary: "SECRET SUMMARY EN",
            aiSummary: "SECRET AI EN",
            html: '<p>SECRET HTML EN</p><img src="/blob/secret-body-en.png">',
            sortOrder: 1,
          },
        ],
      });
      const h = createHarness(sqlite);
      let seenMedia: readonly string[] = [];
      const contrib: FastBatchContributor = {
        afterBatch: async (_session, ctx, state) => {
          seenMedia = ctx.mediaUrls;
          state.entryPluginMeta = { leaked: true };
          state.pluginMetaByEntry = new Map();
        },
      };

      const res = await fetchEntryPageFast(h.d1, "secret", undefined, { contributors: [contrib] });
      const entry = mustBuilt(res, "zh-CN").entry;

      expect(entry.isProtected).toBe(true);
      expect(entry.passwordHint).toBe("hint text");
      expect(entry.summary).toBe("");
      expect(entry.aiSummary).toBeNull();
      expect(entry.contentMd).toBe("");
      expect(entry.renderedHtml).toBe("");
      expect(entry.toc).toEqual([]);
      expect(entry.readingTimeMinutes).toBe(0);
      expect(entry.features).toEqual({
        hasCode: false,
        hasMath: false,
        hasMermaid: false,
        hasImages: false,
      });
      expect("pluginMeta" in entry).toBe(false);
      expect(entry.title).toBe("secret");

      expect(seenMedia).toContain("/secret-cover.png");
      expect(seenMedia).toContain("/author-avatar.png");
      expect(seenMedia).not.toContain("/blob/secret-body-zh.png");
      expect(seenMedia).not.toContain("/blob/secret-body-en.png");
    });

    test("unprotected entry has isProtected=false and passwordHint=null and exposes content", async () => {
      const sqlite = createSqliteDb();
      addEntry(sqlite, {
        slug: "open",
        passwordHash: null,
        passwordHint: "hint without hash",
        translations: [
          { locale: "zh-CN", summary: "Open summary", md: "OPEN MD", html: "<p>OPEN</p>" },
        ],
      });
      const h = createHarness(sqlite);
      const entry = mustBuilt(await fetchEntryPageFast(h.d1, "open")).entry;
      expect(entry.isProtected).toBe(false);
      expect(entry.passwordHint).toBeNull();
      expect(entry.summary).toBe("Open summary");
      expect(entry.contentMd).toBe("OPEN MD");
      expect(entry.renderedHtml).toBe("<p>OPEN</p>");
    });
  });

  describe("schema backward-compatibility fallbacks (PR #788)", () => {
    test("missing allow_raw_html column still succeeds and keeps password protection enforced", async () => {
      const sqlite = createSqliteDb();
      addEntry(sqlite, {
        slug: "locked-no-raw",
        passwordHash: "hash-abc",
        passwordHint: "still-hint",
        allowRawHtml: 1,
        translations: [{ locale: "zh-CN", html: "<p>LOCKED</p>", summary: "s" }],
      });
      sqlite.exec("ALTER TABLE entries DROP COLUMN allow_raw_html");
      const h = createHarness(sqlite);

      const res = await fetchEntryPageFast(h.d1, "locked-no-raw");
      const entry = mustBuilt(res).entry;

      expect(h.stats.batchCalls).toBe(2);
      expect(entry.isProtected).toBe(true);
      expect(entry.passwordHint).toBe("still-hint");
      expect(entry.renderedHtml).toBe("");
      expect(entry.summary).toBe("");
      expect("allowRawHtml" in entry).toBe(false);
    });

    test("missing password_hint isolates only password_hint (password_hash still fetched and enforced)", async () => {
      const sqlite = createSqliteDb();
      addEntry(sqlite, {
        slug: "locked-no-hint",
        passwordHash: "hash-still-here",
        passwordHint: "dropped-hint",
        translations: [{ locale: "zh-CN", html: "<p>LOCKED</p>", md: "MD" }],
      });
      addEntry(sqlite, {
        slug: "open-no-hint",
        translations: [{ locale: "zh-CN", html: "<p>OPEN</p>", md: "OPEN-MD" }],
      });
      sqlite.exec("ALTER TABLE entries DROP COLUMN password_hint");
      const h1 = createHarness(sqlite);
      const h2 = createHarness(sqlite);

      const locked = mustBuilt(await fetchEntryPageFast(h1.d1, "locked-no-hint")).entry;
      expect(h1.stats.batchCalls).toBe(2);
      expect(locked.isProtected).toBe(true);
      expect(locked.passwordHint).toBeNull();
      expect(locked.renderedHtml).toBe("");
      expect(locked.contentMd).toBe("");

      const open = mustBuilt(await fetchEntryPageFast(h2.d1, "open-no-hint")).entry;
      expect(h2.stats.batchCalls).toBe(2);
      expect(open.isProtected).toBe(false);
      expect(open.passwordHint).toBeNull();
      expect(open.renderedHtml).toBe("<p>OPEN</p>");
    });

    test("missing password_hash column succeeds with isProtected=false and visible body", async () => {
      const sqlite = createSqliteDb();
      addEntry(sqlite, {
        slug: "was-locked-detail",
        passwordHash: "hash",
        passwordHint: "hint",
        translations: [
          { locale: "zh-CN", html: "<p>WAS LOCKED</p>", summary: "free", md: "FREE MD" },
        ],
      });
      sqlite.exec("ALTER TABLE entries DROP COLUMN password_hash");
      const h = createHarness(sqlite);

      const entry = mustBuilt(await fetchEntryPageFast(h.d1, "was-locked-detail")).entry;
      expect(h.stats.batchCalls).toBe(2);
      expect(entry.isProtected).toBe(false);
      expect(entry.passwordHint).toBeNull();
      expect(entry.summary).toBe("free");
      expect(entry.contentMd).toBe("FREE MD");
      expect(entry.renderedHtml).toBe("<p>WAS LOCKED</p>");
    });

    test("combined missing allow_raw_html + password_hint still keeps password_hash protection enforced", async () => {
      const sqlite = createSqliteDb();
      addEntry(sqlite, {
        slug: "both-missing",
        passwordHash: "hash-kept",
        passwordHint: "hint-dropped",
        allowRawHtml: 1,
        translations: [{ locale: "zh-CN", html: "<p>KEEP SECRET</p>", md: "SECRET MD" }],
      });
      sqlite.exec("ALTER TABLE entries DROP COLUMN allow_raw_html");
      sqlite.exec("ALTER TABLE entries DROP COLUMN password_hint");
      const h = createHarness(sqlite);

      const entry = mustBuilt(await fetchEntryPageFast(h.d1, "both-missing")).entry;
      expect(h.stats.batchCalls).toBe(3);
      expect(entry.isProtected).toBe(true);
      expect(entry.passwordHint).toBeNull();
      expect(entry.renderedHtml).toBe("");
      expect(entry.contentMd).toBe("");
      expect("allowRawHtml" in entry).toBe(false);
    });

    test("missing entries or site_settings tables return fallback site and buildEntry()=>null", async () => {
      const preloadedSite = makePreloadedSite({}, { siteName: "Preloaded Fallback" });

      const noEntries = createSqliteDb();
      addEntry(noEntries, { slug: "a", translations: [{ locale: "zh-CN" }] });
      noEntries.exec("DROP TABLE entries");
      const h1 = createHarness(noEntries);
      const r1 = await fetchEntryPageFast(h1.d1, "a");
      expect(r1.site).toBe(DEFAULT_PUBLIC_SITE_CONFIG);
      expect(r1.buildEntry("zh-CN")).toBeNull();

      const h1b = createHarness(noEntries);
      const r1b = await fetchEntryPageFast(h1b.d1, "a", preloadedSite);
      expect(r1b.site).toBe(preloadedSite);
      expect(r1b.buildEntry("en")).toBeNull();

      const noSite = createSqliteDb();
      addEntry(noSite, { slug: "a", translations: [{ locale: "zh-CN" }] });
      noSite.exec("DROP TABLE site_settings");
      const r2 = await fetchEntryPageFast(createHarness(noSite).d1, "a");
      expect(r2.site).toBe(DEFAULT_PUBLIC_SITE_CONFIG);
      expect(r2.buildEntry("zh-CN")).toBeNull();
    });

    test("four consecutive missing-column failures stop at 4 batch calls (max retry limit) and reject", async () => {
      const sqlite = createSqliteDb();
      addEntry(sqlite, {
        slug: "retry-cap",
        passwordHash: "h",
        translations: [{ locale: "zh-CN" }],
      });
      const h = createHarness(sqlite);
      const errors = [
        new Error("D1_ERROR: no such column: e.allow_raw_html"),
        new Error("D1_ERROR: no such column: e.password_hint"),
        new Error("D1_ERROR: no such column: e.password_hash"),
        new Error("D1_ERROR: no such column: e.allow_raw_html"),
      ];
      let thrown = 0;
      h.setBatchInterceptor(async () => {
        throw errors[thrown++] ?? errors[3];
      });
      const preloadedSite = makePreloadedSite({}, { siteName: "Preloaded During Cap" });

      await expect(fetchEntryPageFast(h.d1, "retry-cap", preloadedSite)).rejects.toThrow(
        "D1_ERROR: no such column: e.allow_raw_html",
      );
      expect(thrown).toBe(4);
      expect(h.stats.batchCalls).toBe(4);
    });

    test("unhandled required-column error immediately rejects after 1 batch call while genuine missing-table errors fall back to null", async () => {
      const sqlite = createSqliteDb();
      addEntry(sqlite, { slug: "req-col", translations: [{ locale: "zh-CN" }] });
      const hCol = createHarness(sqlite);
      hCol.setBatchError(new Error("D1_ERROR: no such column: e.slug"));

      await expect(fetchEntryPageFast(hCol.d1, "req-col")).rejects.toThrow(
        "D1_ERROR: no such column: e.slug",
      );
      expect(hCol.stats.batchCalls).toBe(1);

      for (const tableError of [
        "D1_ERROR: no such table: entries",
        "D1_ERROR: no such table: site_settings",
      ]) {
        const hTable = createHarness(sqlite);
        hTable.setBatchError(new Error(tableError));
        const res = await fetchEntryPageFast(hTable.d1, "req-col");
        expect(hTable.stats.batchCalls).toBe(1);
        expect(res.site).toBe(DEFAULT_PUBLIC_SITE_CONFIG);
        expect(res.buildEntry("zh-CN")).toBeNull();
      }
    });

    test("unexpected DB errors propagate and are never silently swallowed", async () => {
      const sqlite = createSqliteDb();
      addEntry(sqlite, { slug: "err-post", translations: [{ locale: "zh-CN" }] });
      for (const message of [
        "D1_ERROR: database is locked",
        "D1_ERROR: UNIQUE constraint failed: entries.slug",
        "D1_ERROR: network connection lost",
      ]) {
        const h = createHarness(sqlite);
        h.setBatchError(new Error(message));
        await expect(fetchEntryPageFast(h.d1, "err-post")).rejects.toThrow(message);
        expect(h.stats.batchCalls).toBe(1);
      }
    });
  });

  describe("raw HTML mode and responsive rewriting", () => {
    test("allow_raw_html=1 sets allowRawHtml=true, keeps renderedHtml verbatim, and omits body images from afterBatch mediaUrls", async () => {
      const sqlite = createSqliteDb();
      setSiteSetting(sqlite, "site.avatar", "/site-avatar.png");
      setSiteSetting(sqlite, "site.favicon", "/site-favicon.png");
      sqlite.exec("UPDATE users SET avatar_url = '/user-avatar.png' WHERE id = 1");
      const rawHtml = '<p>Raw</p><img src="/blob/raw-body.png" class="custom">';
      addEntry(sqlite, {
        slug: "raw-post",
        allowRawHtml: 1,
        coverImage: "/cover.png",
        translations: [{ locale: "zh-CN", html: rawHtml }],
      });
      const h = createHarness(sqlite);
      let seenMedia: readonly string[] = [];
      const variantUrl = "https://cdn.test/raw-body-lg.webp";
      const contrib: FastBatchContributor = {
        afterBatch: async (_session, ctx, state) => {
          seenMedia = ctx.mediaUrls;
          state.variantsByUrl = new Map([
            ["/blob/raw-body.png", [makeVariant({ width: 1600, url: variantUrl })]],
          ]);
        },
      };

      const res = await fetchEntryPageFast(h.d1, "raw-post", undefined, {
        contributors: [contrib],
      });
      const entry = mustBuilt(res).entry;

      expect(entry.allowRawHtml).toBe(true);
      expect(entry.renderedHtml).toBe(rawHtml);
      expect(entry.renderedHtml).not.toContain(variantUrl);
      expect(Array.from(seenMedia)).toEqual([
        "/site-avatar.png",
        "/site-favicon.png",
        "/cover.png",
        "/user-avatar.png",
      ]);
      expect(seenMedia).not.toContain("/blob/raw-body.png");
    });

    test("allow_raw_html=0 omits allowRawHtml and rewrites responsive images with variants and blurhash respecting site.blurhashEnabled", async () => {
      const sqlite = createSqliteDb();
      const bodyUrl = "https://cdn.test/body-src.png";
      addEntry(sqlite, {
        slug: "responsive",
        allowRawHtml: 0,
        translations: [
          { locale: "zh-CN", html: `<figure><img src="${bodyUrl}" alt="a"></figure>` },
        ],
      });
      const h = createHarness(sqlite);
      const lgUrl = "https://cdn.test/body-1600.webp";
      const variants = new Map<string, MediaVariantDTO[]>([
        [
          bodyUrl,
          [
            makeVariant({ width: 800, url: "https://cdn.test/body-800.webp" }),
            makeVariant({ width: 1600, url: lgUrl }),
          ],
        ],
      ]);
      const blurhashes: MediaBlurHashLookup = new Map([
        [bodyUrl, { blurhash: "LEHV6nWB2yk8pyo0adR*", width: 800, height: 600 }],
      ]);
      const contrib: FastBatchContributor = {
        afterBatch: async (_session, _ctx, state) => {
          state.variantsByUrl = variants;
          state.blurhashByUrl = blurhashes;
        },
      };

      const enabled = mustBuilt(
        await fetchEntryPageFast(h.d1, "responsive", undefined, { contributors: [contrib] }),
      ).entry;
      expect("allowRawHtml" in enabled).toBe(false);
      expect(enabled.renderedHtml).toContain(`src="${lgUrl}"`);
      expect(enabled.renderedHtml).toContain(
        'data-rin-original-src="https://cdn.test/body-src.png"',
      );
      expect(enabled.renderedHtml).toContain('data-rin-blurhash="LEHV6nWB2yk8pyo0adR*"');
      expect(enabled.renderedHtml).not.toBe(`<figure><img src="${bodyUrl}" alt="a"></figure>`);

      const disabledSite = makePreloadedSite({}, { blurhashEnabled: false });
      const disabled = mustBuilt(
        await fetchEntryPageFast(h.d1, "responsive", disabledSite, { contributors: [contrib] }),
      ).entry;
      expect(disabled.renderedHtml).toContain(`src="${lgUrl}"`);
      expect(disabled.renderedHtml).not.toContain("data-rin-blurhash");
    });
  });

  describe("preloadedSite bypass", () => {
    test("skips site_settings statement (batch size drops by 1), preserves preloadedSite verbatim, excludes site avatar/favicon from afterBatch", async () => {
      const sqlite = createSqliteDb();
      setSiteSetting(sqlite, "site.avatar", "/db-site-avatar.png");
      setSiteSetting(sqlite, "site.favicon", "/db-site-favicon.png");
      setSiteSetting(sqlite, "site.name", "DB Name");
      sqlite.exec("UPDATE users SET avatar_url = '/u-avatar.png' WHERE id = 1");
      addEntry(sqlite, {
        slug: "ps-post",
        coverImage: "/ps-cover.png",
        translations: [{ locale: "zh-CN", html: '<img src="/body-only.png">' }],
      });

      const hWithout = createHarness(sqlite);
      const withoutPreloaded = await fetchEntryPageFast(hWithout.d1, "ps-post");

      const preloadedSite = deepFreeze(
        makePreloadedSite(
          {},
          {
            siteName: "Preloaded Site Name",
            siteAvatar: "/preloaded-avatar.png",
            siteFavicon: "/preloaded-favicon.png",
          },
        ),
      );
      const snapshot = structuredClone(preloadedSite);
      const hWith = createHarness(sqlite);
      let seenMedia: readonly string[] = [];
      const contrib: FastBatchContributor = {
        afterBatch: async (_session, ctx) => {
          seenMedia = ctx.mediaUrls;
        },
      };
      const withPreloaded = await fetchEntryPageFast(hWith.d1, "ps-post", preloadedSite, {
        contributors: [contrib],
      });

      expect(hWithout.stats.batchCalls).toBe(1);
      expect(hWith.stats.batchCalls).toBe(1);
      expect(hWithout.stats.batchSizes[0]! - hWith.stats.batchSizes[0]!).toBe(1);
      expect(hWith.stats.batchSizes[0]).toBe(1);

      expect(withPreloaded.site).toBe(preloadedSite);
      expect(withPreloaded.site.siteName).toBe("Preloaded Site Name");
      expect(preloadedSite).toEqual(snapshot);
      expect(withoutPreloaded.site.siteName).toBe("DB Name");

      expect(Array.from(seenMedia)).toEqual(["/ps-cover.png", "/u-avatar.png", "/body-only.png"]);
      expect(seenMedia).not.toContain("/preloaded-avatar.png");
      expect(seenMedia).not.toContain("/preloaded-favicon.png");
      expect(seenMedia).not.toContain("/db-site-avatar.png");
    });
  });

  describe("contributor orchestration and RTT budget", () => {
    test("contributors with 0, 1, and multiple statements get contiguous parseResults offsets and matching stmtCount", async () => {
      const sqlite = createSqliteDb();
      addEntry(sqlite, { slug: "contrib-offsets", translations: [{ locale: "zh-CN" }] });
      const h = createHarness(sqlite);
      const calls: Array<{ name: string; offset: number; stmtCount: number; markers: unknown[] }> =
        [];
      const readMarkers = (results: ReadonlyArray<D1Result<unknown>>, offset: number, n: number) =>
        Array.from(
          { length: n },
          (_, i) => (results[offset + i]?.results?.[0] as Row | undefined)?.m,
        );

      const contributors: FastBatchContributor[] = [
        {
          buildStatements: () => [],
          parseResults: () => {
            throw new Error("parseResults must not be called for 0-statement contributor");
          },
        },
        {
          buildStatements: (session) => [session.prepare("SELECT 'one-0' AS m")],
          parseResults: (results, offset, _state, _variants, stmtCount) => {
            calls.push({
              name: "one",
              offset,
              stmtCount: stmtCount ?? -1,
              markers: readMarkers(results, offset, 1),
            });
            return 999; // return value must not corrupt next contributor offset
          },
        },
        {
          buildStatements: (session) => [
            session.prepare("SELECT 'multi-0' AS m"),
            session.prepare("SELECT 'multi-1' AS m"),
            session.prepare("SELECT 'multi-2' AS m"),
          ],
          parseResults: (results, offset, _state, _variants, stmtCount) => {
            calls.push({
              name: "multi",
              offset,
              stmtCount: stmtCount ?? -1,
              markers: readMarkers(results, offset, 3),
            });
            return 0;
          },
        },
      ];

      const preloadedSite = makePreloadedSite();
      const resPreloaded = await fetchEntryPageFast(h.d1, "contrib-offsets", preloadedSite, {
        contributors,
      });
      expect(mustBuilt(resPreloaded).entry.slug).toBe("contrib-offsets");
      // Layout with preloadedSite: [entry(0), one(1), multi(2,3,4)]
      expect(calls).toEqual([
        { name: "one", offset: 1, stmtCount: 1, markers: ["one-0"] },
        { name: "multi", offset: 2, stmtCount: 3, markers: ["multi-0", "multi-1", "multi-2"] },
      ]);

      calls.length = 0;
      const resDbSite = await fetchEntryPageFast(h.d1, "contrib-offsets", undefined, {
        contributors,
      });
      expect(mustBuilt(resDbSite).entry.slug).toBe("contrib-offsets");
      // Layout without preloadedSite: [site(0), entry(1), one(2), multi(3,4,5)]
      expect(calls).toEqual([
        { name: "one", offset: 2, stmtCount: 1, markers: ["one-0"] },
        { name: "multi", offset: 3, stmtCount: 3, markers: ["multi-0", "multi-1", "multi-2"] },
      ]);
    });

    test("afterBatch runs in parallel and populates variantsByUrl/blurhashByUrl before parseResults and buildEntry", async () => {
      const sqlite = createSqliteDb();
      const coverUrl = "https://cdn.test/cover-orig.png";
      const bodyUrl = "https://cdn.test/body-orig.png";
      addEntry(sqlite, {
        slug: "parallel-after",
        coverImage: coverUrl,
        translations: [{ locale: "zh-CN", html: `<img src="${bodyUrl}">` }],
      });
      const h = createHarness(sqlite);

      let release!: () => void;
      const barrier = new Promise<void>((resolveFn) => {
        release = resolveFn;
      });
      let started = 0;
      const events: string[] = [];
      let variantsInParse: string | undefined;
      const variantUrl = "https://cdn.test/cover-lg-1440.webp";
      const coverVariants = [makeVariant({ width: 1440, url: variantUrl })];
      const bodyVariants = [
        makeVariant({ width: 1440, url: "https://cdn.test/body-lg-1440.webp" }),
      ];

      const c1: FastBatchContributor = {
        buildStatements: (session) => [session.prepare("SELECT 1 AS ok")],
        afterBatch: async (_session, _ctx, state: FastBatchState) => {
          events.push("after1-start");
          started += 1;
          if (started === 2) release();
          await barrier;
          state.variantsByUrl = new Map([
            [coverUrl, coverVariants],
            [bodyUrl, bodyVariants],
          ]);
          events.push("after1-set-variants");
        },
        parseResults: (_results, _offset, _state, variantsByUrl) => {
          variantsInParse =
            variantsByUrl instanceof Map ? variantsByUrl.get(coverUrl)?.[0]?.url : undefined;
          events.push("parse1");
          return 1;
        },
      };
      const c2: FastBatchContributor = {
        afterBatch: async (_session, _ctx, state: FastBatchState) => {
          events.push("after2-start");
          started += 1;
          if (started === 2) release();
          await barrier;
          state.blurhashByUrl = new Map([
            [coverUrl, { blurhash: "L12345678901", width: 1440, height: 900 }],
          ]);
          events.push("after2-set-blurhash");
        },
      };

      const res = await fetchEntryPageFast(h.d1, "parallel-after", undefined, {
        contributors: [c1, c2],
      });
      expect(events.indexOf("parse1")).toBeGreaterThan(events.indexOf("after1-set-variants"));
      expect(events.indexOf("parse1")).toBeGreaterThan(events.indexOf("after2-set-blurhash"));
      expect(variantsInParse).toBe(variantUrl);

      const entry = mustBuilt(res).entry;
      expect(entry.coverImage).toBe(variantUrl);
      expect(entry.coverBlurhash).toBe("L12345678901");
      expect(entry.renderedHtml).toContain("https://cdn.test/body-lg-1440.webp");
    });

    test("afterBatch is NOT called when filtered mediaUrls is empty", async () => {
      const sqlite = createSqliteDb();
      addEntry(sqlite, {
        slug: "bare-entry",
        translations: [{ locale: "zh-CN", html: "<p>No images at all</p>" }],
      });
      const h = createHarness(sqlite);
      let afterCalls = 0;
      const contrib: FastBatchContributor = {
        afterBatch: async () => {
          afterCalls += 1;
        },
      };

      await fetchEntryPageFast(h.d1, "bare-entry", makePreloadedSite(), {
        contributors: [contrib],
      });
      await fetchEntryPageFast(h.d1, "bare-entry", undefined, { contributors: [contrib] });
      expect(afterCalls).toBe(0);
    });

    test("buildEntry merges pluginMetaByEntry.get(entryId) with entryPluginMeta (entryPluginMeta overrides) and omits empty/protected", async () => {
      const sqlite = createSqliteDb();
      const entryId = addEntry(sqlite, {
        slug: "pm-post",
        coverImage: "/pm-cover.png",
        translations: [{ locale: "zh-CN" }],
      });
      const h = createHarness(sqlite);

      let mergeAfterCalls = 0;
      const mergeContrib: FastBatchContributor = {
        afterBatch: async (_session, _ctx, state) => {
          mergeAfterCalls += 1;
          state.pluginMetaByEntry = new Map([
            [entryId, { shared: "from-by-entry", byEntryOnly: 1 }],
            [entryId + 999, { otherEntry: true }],
          ]);
          state.entryPluginMeta = { shared: "from-entry-meta", entryOnly: 2 };
        },
      };
      const merged = mustBuilt(
        await fetchEntryPageFast(h.d1, "pm-post", undefined, { contributors: [mergeContrib] }),
      ).entry;
      expect(merged.pluginMeta).toEqual({
        shared: "from-entry-meta",
        byEntryOnly: 1,
        entryOnly: 2,
      });
      expect(mergeAfterCalls).toBe(1);
      expect(merged.pluginMeta && "otherEntry" in merged.pluginMeta).toBe(false);

      const emptyContrib: FastBatchContributor = {
        afterBatch: async (_session, _ctx, state) => {
          state.pluginMetaByEntry = new Map();
        },
      };
      const emptyEntry = mustBuilt(
        await fetchEntryPageFast(h.d1, "pm-post", undefined, { contributors: [emptyContrib] }),
      ).entry;
      expect("pluginMeta" in emptyEntry).toBe(false);

      const protectedId = addEntry(sqlite, {
        slug: "pm-protected",
        coverImage: "/pm-protected-cover.png",
        passwordHash: "hash",
        translations: [{ locale: "zh-CN" }],
      });
      let protectedMetaInjected = false;
      const protectedContrib: FastBatchContributor = {
        buildStatements: (session) => [session.prepare("SELECT 1 AS ok")],
        parseResults: (_results, _offset, state) => {
          protectedMetaInjected = true;
          state.pluginMetaByEntry = new Map([[protectedId, { secretMeta: "x" }]]);
          state.entryPluginMeta = { moreSecret: "y" };
          return 1;
        },
        afterBatch: async (_session, _ctx, state) => {
          state.pluginMetaByEntry = new Map([[protectedId, { secretMeta: "x" }]]);
          state.entryPluginMeta = { moreSecret: "y" };
        },
      };
      const protectedEntry = mustBuilt(
        await fetchEntryPageFast(h.d1, "pm-protected", undefined, {
          contributors: [protectedContrib],
        }),
      ).entry;
      expect(protectedMetaInjected).toBe(true);
      expect("pluginMeta" in protectedEntry).toBe(false);
    });

    test("contributor subQuery with bindArgs matches buildEntry winner on slug-vs-id collision and filters visibility/type", async () => {
      const sqlite = createSqliteDb();
      const id1 = addEntry(sqlite, {
        slug: "alpha",
        type: "post",
        translations: [{ locale: "zh-CN", title: "By ID 1" }],
      });
      expect(id1).toBe(1);
      const id2 = addEntry(sqlite, {
        slug: "1",
        type: "post",
        translations: [{ locale: "zh-CN", title: "By Slug 1" }],
      });
      const draftId = addEntry(sqlite, {
        slug: "draft-sub",
        status: "draft",
        translations: [{ locale: "zh-CN" }],
      });
      const futureId = addEntry(sqlite, {
        slug: "future-sub",
        publishedAt: "2999-01-01T00:00:00.000Z",
        translations: [{ locale: "zh-CN" }],
      });
      const unlistedId = addEntry(sqlite, {
        slug: "unlisted-sub",
        listed: 0,
        translations: [{ locale: "zh-CN" }],
      });
      const pageId = addEntry(sqlite, {
        slug: "page-sub",
        type: "page",
        translations: [{ locale: "zh-CN" }],
      });
      const h = createHarness(sqlite);

      const querySubQuery = async (
        lookup: string,
        type?: "post" | "page",
      ): Promise<{ entryId: number | null; subQueryId: number | null }> => {
        let subQueryId: number | null = null;
        const res = await fetchEntryPageFast(h.d1, lookup, makePreloadedSite(), {
          type,
          contributors: [
            {
              buildStatements: (session, ctx) => {
                if (!ctx.subQuery || !ctx.bindArgs) return [];
                return [
                  session.prepare(`SELECT ${ctx.subQuery} AS resolved_id`).bind(...ctx.bindArgs),
                ];
              },
              parseResults: (results, offset) => {
                const row = results[offset]?.results?.[0] as
                  | { resolved_id?: number | null }
                  | undefined;
                subQueryId = row?.resolved_id ?? null;
                return 1;
              },
            },
          ],
        });
        const built = res.buildEntry("zh-CN");
        return { entryId: built?.entry.id ?? null, subQueryId };
      };

      expect(await querySubQuery("1", "post")).toEqual({ entryId: id2, subQueryId: id2 });
      expect(await querySubQuery(String(draftId))).toEqual({ entryId: null, subQueryId: null });
      expect(await querySubQuery(String(futureId))).toEqual({ entryId: null, subQueryId: null });
      expect(await querySubQuery(String(unlistedId))).toEqual({
        entryId: unlistedId,
        subQueryId: unlistedId,
      });
      expect(await querySubQuery(String(pageId), "post")).toEqual({
        entryId: null,
        subQueryId: null,
      });
      expect(await querySubQuery(String(pageId), "page")).toEqual({
        entryId: pageId,
        subQueryId: pageId,
      });
      expect(await querySubQuery("999999")).toEqual({ entryId: null, subQueryId: null });
    });

    test("missing password_hint with allow_raw_html=1 keeps full redaction across repeated builds and never leaks hash", async () => {
      const sqlite = createSqliteDb();
      const entryId = addEntry(sqlite, {
        slug: "raw-locked-no-hint",
        allowRawHtml: 1,
        passwordHash: "SUPER_SECRET_HASH_TOKEN",
        passwordHint: "secret-hint-gone",
        coverImage: "/raw-locked-cover.png",
        translations: [
          {
            locale: "zh-CN",
            title: "Locked ZH",
            summary: "ZH secret",
            aiSummary: "ZH ai secret",
            md: "ZH md secret",
            html: '<p><img src="/raw-secret-zh.png">ZH html</p>',
          },
          {
            locale: "en",
            title: "Locked EN",
            summary: "EN secret",
            aiSummary: "EN ai secret",
            md: "EN md secret",
            html: '<p><img src="/raw-secret-en.png">EN html</p>',
          },
        ],
      });
      sqlite.exec("ALTER TABLE entries DROP COLUMN password_hint");
      const h = createHarness(sqlite);
      let seenMedia: readonly string[] = [];
      const res = await fetchEntryPageFast(h.d1, "raw-locked-no-hint", makePreloadedSite(), {
        contributors: [
          {
            buildStatements: (session) => [session.prepare("SELECT 1 AS ok")],
            parseResults: (_results, _offset, state) => {
              state.pluginMetaByEntry = new Map([[entryId, { secret: true }]]);
              state.entryPluginMeta = { leaked: true };
              return 1;
            },
            afterBatch: async (_session, ctx) => {
              seenMedia = ctx.mediaUrls;
            },
          },
        ],
      });
      for (const locale of ["zh-CN", "en", "zh-CN"] as const) {
        const built = res.buildEntry(locale)!;
        expect(built.entry.isProtected).toBe(true);
        expect(built.entry.passwordHint).toBeNull();
        expect(built.entry.summary).toBe("");
        expect(built.entry.aiSummary).toBeNull();
        expect(built.entry.contentMd).toBe("");
        expect(built.entry.renderedHtml).toBe("");
        expect(built.entry.toc).toEqual([]);
        expect(built.entry.readingTimeMinutes).toBe(0);
        expect("pluginMeta" in built.entry).toBe(false);
        expect(JSON.stringify(built)).not.toContain("SUPER_SECRET_HASH_TOKEN");
      }
      expect(seenMedia).not.toContain("/raw-secret-zh.png");
      expect(seenMedia).not.toContain("/raw-secret-en.png");
    });

    test("missing allow_raw_html column on unprotected entry preserves responsive image rewriting", async () => {
      const sqlite = createSqliteDb();
      const imgUrl = "https://cdn.test/legacy-body.png";
      addEntry(sqlite, {
        slug: "legacy-no-raw-col",
        translations: [{ locale: "zh-CN", html: `<p><img src="${imgUrl}" alt="ok"></p>` }],
      });
      sqlite.exec("ALTER TABLE entries DROP COLUMN allow_raw_html");
      const h = createHarness(sqlite);
      const res = await fetchEntryPageFast(h.d1, "legacy-no-raw-col", makePreloadedSite(), {
        contributors: [
          {
            afterBatch: async (_session, _ctx, state) => {
              state.variantsByUrl = new Map([
                [imgUrl, [makeVariant({ width: 1440, url: "https://cdn.test/legacy-1440.webp" })]],
              ]);
            },
          },
        ],
      });
      const entry = mustBuilt(res).entry;
      expect(entry.allowRawHtml).toBeUndefined();
      expect(entry.renderedHtml).toContain("https://cdn.test/legacy-1440.webp");
    });

    test("stats/comments defaults and overrides plus extras propagated on both return object and buildEntry output", async () => {
      const sqlite = createSqliteDb();
      const entryId = addEntry(sqlite, {
        slug: "defaults-post",
        coverImage: "/defaults-cover.png",
        translations: [{ locale: "zh-CN" }],
      });
      const h = createHarness(sqlite);

      const plain = await fetchEntryPageFast(h.d1, "defaults-post");
      expect(plain.extras).toEqual({});
      const defaultBuilt = mustBuilt(plain);
      expect(defaultBuilt.stats).toEqual({ entryId, pv: 0, uv: 0 });
      expect(defaultBuilt.comments).toEqual([]);
      expect(defaultBuilt.extras).toEqual({});
      expect(defaultBuilt.entry.tags).toEqual([]);
      expect("category" in defaultBuilt.entry).toBe(false);

      const tags: TagDTO[] = [{ id: 7, slug: "tag7", name: "Tag Seven" }];
      const category: CategorySummaryDTO = { id: 3, slug: "cat3", name: "Cat Three" };
      const stats = { entryId, pv: 42, uv: 17 };
      const comments: CommentDTO[] = [
        {
          id: 5,
          entryId,
          parentId: null,
          authorName: "Alice",
          authorAvatar: null,
          authorWebsite: null,
          isRegisteredUser: false,
          content: "Nice post",
          status: "approved",
          createdAt: "2026-02-01T00:00:00.000Z",
        },
      ];
      let defaultsAfterCalls = 0;
      const contrib: FastBatchContributor = {
        afterBatch: async (_session, _ctx, state) => {
          defaultsAfterCalls += 1;
          state.entryTags = tags;
          state.entryCategory = category;
          state.stats = stats;
          state.comments = comments;
          state.extras = { analyticsReady: true };
        },
      };
      const res = await fetchEntryPageFast(h.d1, "defaults-post", undefined, {
        contributors: [contrib],
      });
      expect(defaultsAfterCalls).toBe(1);
      expect(res.extras).toEqual({ analyticsReady: true });
      const built = mustBuilt(res);
      expect(built.extras).toEqual({ analyticsReady: true });
      expect(built.stats).toEqual(stats);
      expect(built.comments).toEqual(comments);
      expect(built.entry.tags).toEqual(tags);
      expect(built.entry.category).toEqual(category);

      const parseContrib: FastBatchContributor = {
        buildStatements: (session) => [session.prepare("SELECT 1 AS one")],
        afterBatch: async (_session, _ctx, state) => {
          state.extras = { base: true };
        },
        parseResults: (_results, _offset, state) => {
          state.stats = stats;
          state.comments = comments;
          state.extras = { ...(state.extras ?? {}), parsed: 1 };
          return 1;
        },
      };
      const res2 = await fetchEntryPageFast(h.d1, "defaults-post", undefined, {
        contributors: [parseContrib],
      });
      expect(res2.extras).toEqual({ base: true, parsed: 1 });
      const built2 = mustBuilt(res2);
      expect(built2.extras).toEqual({ base: true, parsed: 1 });
      expect(built2.stats).toEqual(stats);
      expect(built2.comments).toEqual(comments);
    });

    test("password-protected entry redacts comments and extras from buildEntry even when contributors populate them", async () => {
      const sqlite = createSqliteDb();
      const entryId = addEntry(sqlite, {
        slug: "locked-comments",
        passwordHash: "$scrypt$secret",
        passwordHint: "secret hint",
        translations: [{ locale: "zh-CN", html: "<p>SECRET</p>" }],
      });
      const h = createHarness(sqlite);
      const leakedComment: CommentDTO = {
        id: 77,
        entryId,
        parentId: null,
        authorName: "Leaker",
        authorAvatar: null,
        authorWebsite: null,
        isRegisteredUser: false,
        content: "Private comment body",
        status: "approved",
        createdAt: "2026-02-01T00:00:00.000Z",
      };
      const contrib: FastBatchContributor = {
        buildStatements: (session) => [session.prepare("SELECT 1 AS ok")],
        afterBatch: async (_session, _ctx, state) => {
          state.comments = [leakedComment];
          state.extras = {
            commentImagesById: { 77: [{ id: "img-1", url: "/api/v1/comments/images/img-1" }] },
            customSecret: "must-not-leak",
          };
          state.entryPluginMeta = { privateMeta: true };
        },
        parseResults: (_results, _offset, state) => {
          state.comments = [leakedComment];
          state.extras = { ...(state.extras ?? {}), parsedSecret: "must-not-leak" };
          return 1;
        },
      };

      const res = await fetchEntryPageFast(h.d1, "locked-comments", undefined, {
        contributors: [contrib],
      });
      const built = mustBuilt(res);
      expect(built.entry.isProtected).toBe(true);
      expect(built.entry.pluginMeta).toBeUndefined();
      expect(built.comments).toEqual([]);
      expect(built.extras).toEqual({});
    });

    test("D1 RTT budget: exactly 1 session.batch() call on valid schema and buildEntry issues no extra batch/all queries", async () => {
      const sqlite = createSqliteDb();
      addEntry(sqlite, {
        slug: "no-media",
        translations: [
          { locale: "zh-CN", html: "<p>text</p>" },
          { locale: "en", html: "<p>text</p>" },
        ],
      });
      const h1 = createHarness(sqlite);
      let afterRan = 0;
      const c: FastBatchContributor = {
        afterBatch: async (session) => {
          afterRan += 1;
          await session.prepare("SELECT 1 AS v").all();
        },
      };
      const r1 = await fetchEntryPageFast(h1.d1, "no-media", undefined, { contributors: [c] });
      mustBuilt(r1, "zh-CN");
      mustBuilt(r1, "en");
      expect(afterRan).toBe(0);
      expect(h1.stats.batchCalls).toBe(1);
      expect(h1.stats.allCalls).toBe(0);

      // With media URLs and contributor queries in afterBatch: still exactly 1 batch() from fetchEntryPageFast.
      sqlite.exec("UPDATE users SET avatar_url = '/avatar-q.png' WHERE id = 1");
      addEntry(sqlite, {
        slug: "with-media",
        coverImage: "/cover-q.png",
        translations: [{ locale: "zh-CN", html: '<img src="/img-q.png">' }],
      });
      const h2 = createHarness(sqlite);
      let mediaSeen = 0;
      const r2 = await fetchEntryPageFast(h2.d1, "with-media", undefined, {
        contributors: [
          {
            buildStatements: (session) => [session.prepare("SELECT 5 AS n")],
            afterBatch: async (session, ctx) => {
              mediaSeen = ctx.mediaUrls.length;
              await session.prepare("SELECT 1 AS v").all();
            },
          },
        ],
      });
      expect(mediaSeen).toBeGreaterThan(0);
      expect(h2.stats.batchCalls).toBe(1);
      const allCallsAfterRead = h2.stats.allCalls;
      mustBuilt(r2, "zh-CN");
      expect(h2.stats.batchCalls).toBe(1);
      expect(h2.stats.allCalls).toBe(allCallsAfterRead);
    });
  });

  describe("permalink, author fallback, flags, reading time, and JSON fields", () => {
    test("permalink path respects default slug format, post id format, and page slug path", async () => {
      const sqlite = createSqliteDb();
      const postId = addEntry(sqlite, {
        slug: "my-post",
        type: "post",
        translations: [{ locale: "zh-CN" }],
      });
      addEntry(sqlite, { slug: "about", type: "page", translations: [{ locale: "zh-CN" }] });
      const h = createHarness(sqlite);

      expect(mustBuilt(await fetchEntryPageFast(h.d1, "my-post")).entry.path).toBe("/post/my-post");
      expect(mustBuilt(await fetchEntryPageFast(h.d1, "about")).entry.path).toBe("/about");

      setSiteSetting(sqlite, "entries.config", { postPermalinkFormat: "/post/:id" });
      expect(mustBuilt(await fetchEntryPageFast(h.d1, "my-post")).entry.path).toBe(
        `/post/${postId}`,
      );
      expect(mustBuilt(await fetchEntryPageFast(h.d1, "about")).entry.path).toBe("/about");

      const idFormatPreloaded = makePreloadedSite(
        {},
        { publicSettings: { "entries.config": { postPermalinkFormat: "/posts/:slug" } } },
      );
      expect(
        mustBuilt(await fetchEntryPageFast(h.d1, "my-post", idFormatPreloaded)).entry.path,
      ).toBe("/posts/my-post");
    });

    test("numeric slug collision prefers e.id when postPermalinkFormat is /post/:id and e.slug otherwise, including malformed config JSON", async () => {
      const sqlite = createSqliteDb();
      const realId = addEntry(sqlite, {
        slug: "real-first",
        type: "post",
        translations: [{ locale: "zh-CN", title: "Real First" }],
      });
      const collidingId = addEntry(sqlite, {
        slug: String(realId),
        type: "post",
        translations: [{ locale: "zh-CN", title: "Numeric Slug Collision" }],
      });
      expect(collidingId).not.toBe(realId);
      const lookup = String(realId);
      const h = createHarness(sqlite);

      // Default /post/:slug prefers slug match.
      expect(mustBuilt(await fetchEntryPageFast(h.d1, lookup)).entry.id).toBe(collidingId);

      // DB-backed /post/:id prefers id match (no preloadedSite).
      setSiteSetting(sqlite, "entries.config", { postPermalinkFormat: "/post/:id" });
      expect(mustBuilt(await fetchEntryPageFast(h.d1, lookup)).entry.id).toBe(realId);

      // preloadedSite /post/:id also prefers id match, while /post/:slug keeps slug match.
      const preId = makePreloadedSite(
        {},
        { publicSettings: { "entries.config": { postPermalinkFormat: "/post/:id" } } },
      );
      expect(mustBuilt(await fetchEntryPageFast(h.d1, lookup, preId)).entry.id).toBe(realId);

      const preSlug = makePreloadedSite(
        {},
        { publicSettings: { "entries.config": { postPermalinkFormat: "/post/:slug" } } },
      );
      expect(mustBuilt(await fetchEntryPageFast(h.d1, lookup, preSlug)).entry.id).toBe(collidingId);

      // Malformed JSON in entries.config must not throw and falls back to slug match.
      sqlite
        .prepare("UPDATE site_settings SET value_json = '{bad json' WHERE key = 'entries.config'")
        .run();
      expect(mustBuilt(await fetchEntryPageFast(h.d1, lookup)).entry.id).toBe(collidingId);
    });

    test("author fallbacks when user row missing, pinned/listed booleans, CJK+Latin reading time, toc/features JSON and malformed fallback", async () => {
      const sqlite = createSqliteDb();
      const cjkText = "汉".repeat(350); // 350 CJK chars -> 3-byte UTF-8 -> ceil(350/300) = 2
      const latinText = "a".repeat(3000); // 3000 chars -> ~545 words -> ceil(545/220) = 3
      const orphanUserId = 4242;
      addEntry(sqlite, {
        slug: "authorless",
        pinned: 1,
        listed: 0,
        authorId: orphanUserId,
        translations: [
          {
            locale: "zh-CN",
            plainText: cjkText,
            tocJson: '[{"id":"h1","text":"H1","depth":2}]',
            featuresJson: '{"hasCode":true,"hasMath":false,"hasMermaid":true,"hasImages":false}',
            renderVersion: 4,
          },
          { locale: "en", plainText: latinText },
          { locale: "ja", plainText: "short text" },
        ],
      });
      const h = createHarness(sqlite);
      const res = await fetchEntryPageFast(h.d1, "authorless");

      const zh = mustBuilt(res, "zh-CN").entry;
      expect(zh.author).toEqual({
        id: orphanUserId,
        username: "unknown",
        displayName: "Unknown",
        avatarUrl: null,
      });
      expect(zh.pinned).toBe(true);
      expect(zh.listed).toBe(false);
      expect(zh.readingTimeMinutes).toBe(2);
      expect(zh.toc).toEqual([{ id: "h1", text: "H1", depth: 2 }]);
      expect(zh.features).toEqual({
        hasCode: true,
        hasMath: false,
        hasMermaid: true,
        hasImages: false,
      });
      expect(zh.renderVersion).toBe(4);

      expect(mustBuilt(res, "en").entry.readingTimeMinutes).toBe(3);
      expect(mustBuilt(res, "ja").entry.readingTimeMinutes).toBe(1);

      const malformedId = addEntry(sqlite, {
        slug: "malformed-json",
        translations: [
          { locale: "zh-CN", tocJson: "{not-valid-toc", featuresJson: "{not-valid-features" },
        ],
      });
      expect(malformedId).toBeGreaterThan(0);
      const malformed = mustBuilt(await fetchEntryPageFast(h.d1, "malformed-json")).entry;
      expect(malformed.toc).toEqual([]);
      expect(malformed.features).toEqual({
        hasCode: false,
        hasMath: false,
        hasMermaid: false,
        hasImages: false,
      });
    });
  });

  describe("non-public entry media and protected no-leak orchestration", () => {
    test("non-public/draft/future entry yields null entryRow with empty entry mediaUrls; afterBatch skipped when preloadedSite set", async () => {
      const sqlite = createSqliteDb();
      sqlite.exec("UPDATE users SET avatar_url = '/author-av.png' WHERE id = 1");
      setSiteSetting(sqlite, "site.avatar", "/site-av.png");
      setSiteSetting(sqlite, "site.favicon", "/site-fav.png");
      addEntry(sqlite, {
        slug: "draft-hidden",
        status: "draft",
        coverImage: "/draft-cover.png",
        translations: [{ locale: "zh-CN", html: '<img src="/draft-body.png">' }],
      });
      addEntry(sqlite, {
        slug: "future-hidden",
        publishedAt: "2999-06-01T00:00:00.000Z",
        coverImage: "/future-cover.png",
        translations: [{ locale: "zh-CN" }],
      });

      for (const slug of ["draft-hidden", "future-hidden", "does-not-exist"]) {
        const h = createHarness(sqlite);
        let seenMedia: readonly string[] | undefined;
        let afterCalls = 0;
        const contrib: FastBatchContributor = {
          afterBatch: async (_session, ctx, state) => {
            afterCalls += 1;
            seenMedia = ctx.mediaUrls;
            expect(state.entryId).toBeUndefined();
          },
        };
        const resDbSite = await fetchEntryPageFast(h.d1, slug, undefined, {
          contributors: [contrib],
        });
        expect(resDbSite.buildEntry("zh-CN")).toBeNull();
        expect(afterCalls).toBe(1);
        expect(Array.from(seenMedia ?? [])).toEqual(["/site-av.png", "/site-fav.png"]);

        const h2 = createHarness(sqlite);
        let preloadedAfterCalls = 0;
        const resPreloaded = await fetchEntryPageFast(h2.d1, slug, makePreloadedSite(), {
          contributors: [
            {
              afterBatch: async () => {
                preloadedAfterCalls += 1;
              },
            },
          ],
        });
        expect(resPreloaded.buildEntry("zh-CN")).toBeNull();
        expect(preloadedAfterCalls).toBe(0);
      }
    });

    test("protected entry never leaks pluginMeta or body images even when contributors populate them", async () => {
      const sqlite = createSqliteDb();
      const id = addEntry(sqlite, {
        slug: "fortress",
        passwordHash: "strong-hash",
        passwordHint: "only-hint",
        coverImage: "/fortress-cover.png",
        translations: [
          {
            locale: "zh-CN",
            html: '<img src="/blob/fortress-body.png">SECRET',
            md: "SECRET MD",
            summary: "SECRET SUMMARY",
            aiSummary: "SECRET AI",
          },
        ],
      });
      const h = createHarness(sqlite);
      let seenMedia: readonly string[] = [];
      let afterCalls = 0;
      let parseCalls = 0;
      const contrib: FastBatchContributor = {
        buildStatements: (session) => [session.prepare("SELECT 'pm' AS tag")],
        afterBatch: async (_session, ctx, state) => {
          afterCalls += 1;
          seenMedia = ctx.mediaUrls;
          state.entryPluginMeta = { entryMetaSecret: true };
          state.pluginMetaByEntry = new Map([[id, { byIdSecret: 123 }]]);
        },
        parseResults: (_results, _offset, state) => {
          parseCalls += 1;
          state.entryPluginMeta = { ...(state.entryPluginMeta ?? {}), fromParse: "secret" };
          return 1;
        },
      };

      const res = await fetchEntryPageFast(h.d1, "fortress", makePreloadedSite(), {
        contributors: [contrib],
      });
      const entry = mustBuilt(res).entry;
      expect(afterCalls).toBe(1);
      expect(parseCalls).toBe(1);
      expect(entry.isProtected).toBe(true);
      expect(entry.passwordHint).toBe("only-hint");
      expect(entry.pluginMeta).toBeUndefined();
      expect("pluginMeta" in entry).toBe(false);
      expect(entry.summary).toBe("");
      expect(entry.aiSummary).toBeNull();
      expect(entry.contentMd).toBe("");
      expect(entry.renderedHtml).toBe("");
      expect(seenMedia).toEqual(["/fortress-cover.png"]);
      expect(seenMedia).not.toContain("/blob/fortress-body.png");
    });
  });
});

describe("Track 2 — [provisional] Characterization Tests", () => {
  test("[provisional] includeContentMd=false with gateLocale omits content_md from payload and still gates inactive non-default renderedHtml", async () => {
    const sqlite = createSqliteDb();
    addEntry(sqlite, {
      slug: "gate-no-md",
      translations: [
        { locale: "zh-CN", md: "MD-ZH", html: "<p>HTML-ZH</p>", sortOrder: 0 },
        { locale: "en", md: "MD-EN", html: "<p>HTML-EN</p>", sortOrder: 1 },
        { locale: "ja", md: "MD-JA", html: "<p>HTML-JA</p>", sortOrder: 2 },
      ],
    });
    const h = createHarness(sqlite);
    const res = await fetchEntryPageFast(h.d1, "gate-no-md", undefined, {
      includeContentMd: false,
      locale: "en",
    });

    expect(mustBuilt(res, "en").entry.contentMd).toBe("");
    expect(mustBuilt(res, "en").entry.renderedHtml).toBe("<p>HTML-EN</p>");
    expect(mustBuilt(res, "zh-CN").entry.contentMd).toBe("");
    expect(mustBuilt(res, "zh-CN").entry.renderedHtml).toBe("<p>HTML-ZH</p>");
    const ja = mustBuilt(res, "ja").entry;
    expect(ja.contentMd).toBe("");
    expect(ja.renderedHtml).toBe("");
  });

  test("[provisional] gateLocale where gate locale equals default locale leaves only default body ungated", async () => {
    const sqlite = createSqliteDb();
    addEntry(sqlite, {
      slug: "gate-eq-default",
      translations: [
        { locale: "zh-CN", md: "MD-ZH", html: "<p>ZH</p>", sortOrder: 0 },
        { locale: "en", md: "MD-EN", html: "<p>EN</p>", sortOrder: 1 },
      ],
    });
    const h = createHarness(sqlite);
    const res = await fetchEntryPageFast(h.d1, "gate-eq-default", undefined, { locale: "zh-CN" });

    expect(mustBuilt(res, "zh-CN").entry.renderedHtml).toBe("<p>ZH</p>");
    const en = mustBuilt(res, "en").entry;
    expect(en.title).toBe("gate-eq-default");
    expect(en.contentMd).toBe("");
    expect(en.renderedHtml).toBe("");
  });

  test("[provisional] gateLocale non-default locale leaves gate locale and default locale bodies ungated", async () => {
    const sqlite = createSqliteDb();
    addEntry(sqlite, {
      slug: "gate-ne-default",
      translations: [
        { locale: "zh-CN", md: "MD-ZH", html: "<p>ZH</p>", sortOrder: 0 },
        { locale: "en", md: "MD-EN", html: "<p>EN</p>", sortOrder: 1 },
        { locale: "ja", md: "MD-JA", html: "<p>JA</p>", sortOrder: 2 },
      ],
    });
    const h = createHarness(sqlite);
    const res = await fetchEntryPageFast(h.d1, "gate-ne-default", undefined, { locale: "en" });

    expect(mustBuilt(res, "zh-CN").entry.renderedHtml).toBe("<p>ZH</p>");
    expect(mustBuilt(res, "en").entry.renderedHtml).toBe("<p>EN</p>");
    const ja = mustBuilt(res, "ja").entry;
    expect(ja.contentMd).toBe("");
    expect(ja.renderedHtml).toBe("");
  });

  test("[provisional] gateLocale missing from translations leaves only default body ungated and buildEntry missing locale falls back", async () => {
    const sqlite = createSqliteDb();
    addEntry(sqlite, {
      slug: "gate-missing-locale",
      translations: [
        { locale: "zh-CN", md: "MD-ZH", html: "<p>ZH</p>", sortOrder: 0 },
        { locale: "en", md: "MD-EN", html: "<p>EN</p>", sortOrder: 1 },
      ],
    });
    const h = createHarness(sqlite);
    const res = await fetchEntryPageFast(h.d1, "gate-missing-locale", undefined, { locale: "ja" });

    expect(mustBuilt(res, "zh-CN").entry.renderedHtml).toBe("<p>ZH</p>");
    expect(mustBuilt(res, "en").entry.renderedHtml).toBe("");
    const missing = mustBuilt(res, "ja").entry;
    expect(missing.locale).toBe("zh-CN");
    expect(missing.requestedLocale).toBe("ja");
    expect(missing.isFallbackLocale).toBe(true);
    expect(missing.renderedHtml).toBe("<p>ZH</p>");
  });

  test("[provisional] empty rendered_html yields empty renderedHtml and no body image URLs for that translation", async () => {
    const sqlite = createSqliteDb();
    addEntry(sqlite, {
      slug: "empty-html",
      translations: [{ locale: "zh-CN", html: "" }],
    });
    const h = createHarness(sqlite);
    let seenMedia: readonly string[] = [];
    const res = await fetchEntryPageFast(h.d1, "empty-html", undefined, {
      contributors: [
        {
          buildStatements: (session) => [session.prepare("SELECT 1 AS dummy")],
          afterBatch: async (_session, ctx) => {
            seenMedia = ctx.mediaUrls;
          },
        },
      ],
    });
    expect(mustBuilt(res).entry.renderedHtml).toBe("");
    expect(seenMedia).toEqual([]);
  });

  test("[provisional] malformed _translations_json parses to empty list and buildEntry() returns null", async () => {
    const sqlite = createSqliteDb();
    addEntry(sqlite, { slug: "bad-tr-json", translations: [{ locale: "zh-CN" }] });
    const h = createHarness(sqlite);
    h.setBatchResultMapper((results) =>
      results.map((r) => ({
        ...r,
        results: r.results.map((raw) =>
          (raw as Row).slug === "bad-tr-json"
            ? { ...(raw as Row), _translations_json: "{broken-json" }
            : raw,
        ),
      })),
    );

    const res = await fetchEntryPageFast(h.d1, "bad-tr-json");
    expect(res.buildEntry("zh-CN")).toBeNull();
    expect(res.buildEntry("en")).toBeNull();
  });

  test("[provisional] author avatar resolves xs variant while cover image resolves lg variant", async () => {
    const sqlite = createSqliteDb();
    const avatarUrl = "https://cdn.test/avatar-orig.png";
    const coverUrl = "https://cdn.test/cover-orig.png";
    sqlite.prepare("UPDATE users SET avatar_url = ? WHERE id = 1").run(avatarUrl);
    addEntry(sqlite, {
      slug: "variants-sizes",
      coverImage: coverUrl,
      translations: [{ locale: "zh-CN" }],
    });
    const h = createHarness(sqlite);

    const contrib: FastBatchContributor = {
      afterBatch: async (_session, ctx, state) => {
        expect(ctx.mediaUrls).toContain(avatarUrl);
        expect(ctx.mediaUrls).toContain(coverUrl);
        state.variantsByUrl = new Map([
          [
            avatarUrl,
            [
              makeVariant({ width: 80, url: "https://cdn.test/av-80.webp" }),
              makeVariant({ width: 160, url: "https://cdn.test/av-160.webp" }),
              makeVariant({ width: 800, url: "https://cdn.test/av-800.webp" }),
            ],
          ],
          [
            coverUrl,
            [
              makeVariant({ width: 160, url: "https://cdn.test/cov-160.webp" }),
              makeVariant({ width: 800, url: "https://cdn.test/cov-800.webp" }),
              makeVariant({ width: 1440, url: "https://cdn.test/cov-1440.webp" }),
            ],
          ],
        ]);
      },
    };

    const entry = mustBuilt(
      await fetchEntryPageFast(h.d1, "variants-sizes", undefined, { contributors: [contrib] }),
    ).entry;
    expect(entry.author.avatarUrl).toBe("https://cdn.test/av-160.webp");
    expect(entry.coverImage).toBe("https://cdn.test/cov-1440.webp");
  });

  test("[provisional] siteAvatar and siteFavicon resolve xs variants when site is not preloaded", async () => {
    const sqlite = createSqliteDb();
    const avatar = "https://cdn.test/site-avatar-orig.png";
    const favicon = "https://cdn.test/site-favicon-orig.png";
    setSiteSetting(sqlite, "site.avatar", avatar);
    setSiteSetting(sqlite, "site.favicon", favicon);
    addEntry(sqlite, { slug: "site-xs", translations: [{ locale: "zh-CN" }] });
    const h = createHarness(sqlite);

    const contrib: FastBatchContributor = {
      afterBatch: async (_session, _ctx, state) => {
        state.variantsByUrl = new Map([
          [
            avatar,
            [
              makeVariant({ width: 160, url: "https://cdn.test/site-av-xs.webp" }),
              makeVariant({ width: 640, url: "https://cdn.test/site-av-md.webp" }),
            ],
          ],
          [favicon, [makeVariant({ width: 160, url: "https://cdn.test/site-fav-xs.webp" })]],
        ]);
      },
    };
    const res = await fetchEntryPageFast(h.d1, "site-xs", undefined, { contributors: [contrib] });
    expect(res.site.siteAvatar).toBe("https://cdn.test/site-av-xs.webp");
    expect(res.site.siteFavicon).toBe("https://cdn.test/site-fav-xs.webp");
  });

  test("[provisional] missing password_hash + missing allow_raw_html simultaneously recovers unprotected in 3 batch calls", async () => {
    const sqlite = createSqliteDb();
    addEntry(sqlite, {
      slug: "both-hash-raw-missing",
      passwordHash: "hash-ignored",
      passwordHint: "hint-ignored",
      allowRawHtml: 1,
      translations: [{ locale: "zh-CN", html: "<p>NOW VISIBLE</p>", summary: "visible summary" }],
    });
    sqlite.exec("ALTER TABLE entries DROP COLUMN password_hash");
    sqlite.exec("ALTER TABLE entries DROP COLUMN allow_raw_html");
    const h = createHarness(sqlite);

    const entry = mustBuilt(await fetchEntryPageFast(h.d1, "both-hash-raw-missing")).entry;
    expect(h.stats.batchCalls).toBe(3);
    expect(entry.isProtected).toBe(false);
    expect(entry.passwordHint).toBeNull();
    expect(entry.summary).toBe("visible summary");
    expect(entry.renderedHtml).toBe("<p>NOW VISIBLE</p>");
  });

  test("[provisional] non-missing-column error on the 4th attempt propagates after exactly 4 batch calls", async () => {
    const sqlite = createSqliteDb();
    addEntry(sqlite, {
      slug: "retry-cap-throw",
      passwordHash: "h",
      translations: [{ locale: "zh-CN" }],
    });
    const h = createHarness(sqlite);
    const errors = [
      new Error("D1_ERROR: no such column: e.allow_raw_html"),
      new Error("D1_ERROR: no such column: e.password_hint"),
      new Error("D1_ERROR: no such column: e.password_hash"),
      new Error("D1_ERROR: simulated storage outage after retries"),
    ];
    h.setBatchInterceptor(async () => {
      throw errors[h.stats.batchCalls - 1] ?? errors[3];
    });

    await expect(fetchEntryPageFast(h.d1, "retry-cap-throw")).rejects.toThrow(
      "simulated storage outage after retries",
    );
    expect(h.stats.batchCalls).toBe(4);
  });

  test("[provisional] safeJson invalid toc_json/features_json and null values fall back to [] and DEFAULT_FEATURES", async () => {
    const sqlite = createSqliteDb();
    addEntry(sqlite, {
      slug: "safe-json-invalid",
      translations: [
        {
          locale: "zh-CN",
          tocJson: "null-not-json{",
          featuresJson: "[1,2",
        },
      ],
    });
    const h = createHarness(sqlite);
    const entry = mustBuilt(await fetchEntryPageFast(h.d1, "safe-json-invalid")).entry;
    expect(entry.toc).toEqual([]);
    expect(entry.features).toEqual({
      hasCode: false,
      hasMath: false,
      hasMermaid: false,
      hasImages: false,
    });

    const hNull = createHarness(sqlite);
    hNull.setBatchResultMapper((results) =>
      rewriteEntryTranslationsJson(results, (rows) =>
        rows.map((r) => ({ ...r, toc_json: null, features_json: null })),
      ),
    );
    const nullEntry = mustBuilt(await fetchEntryPageFast(hNull.d1, "safe-json-invalid")).entry;
    expect(nullEntry.toc).toEqual([]);
    expect(nullEntry.features).toEqual({
      hasCode: false,
      hasMath: false,
      hasMermaid: false,
      hasImages: false,
    });
  });

  test("[provisional] plain_text NULL/empty lengths yield readingTimeMinutes = 1", async () => {
    const sqlite = createSqliteDb();
    addEntry(sqlite, {
      slug: "empty-plain",
      translations: [{ locale: "zh-CN", plainText: "" }],
    });
    const h = createHarness(sqlite);
    expect(mustBuilt(await fetchEntryPageFast(h.d1, "empty-plain")).entry.readingTimeMinutes).toBe(
      1,
    );

    const h2 = createHarness(sqlite);
    h2.setBatchResultMapper((results) =>
      rewriteEntryTranslationsJson(results, (rows) =>
        rows.map((r) => ({ ...r, plain_len: null, plain_bytes: null })),
      ),
    );
    expect(mustBuilt(await fetchEntryPageFast(h2.d1, "empty-plain")).entry.readingTimeMinutes).toBe(
      1,
    );
  });

  test("[provisional] raw HTML with password protection simultaneously keeps allowRawHtml=true while isProtected redaction wins", async () => {
    const sqlite = createSqliteDb();
    addEntry(sqlite, {
      slug: "raw-and-locked",
      allowRawHtml: 1,
      passwordHash: "hash-raw",
      passwordHint: "raw-hint",
      translations: [
        {
          locale: "zh-CN",
          html: '<div><img src="/blob/raw-secret.png"></div>',
          md: "RAW SECRET MD",
          summary: "RAW SECRET SUMMARY",
        },
      ],
    });
    const h = createHarness(sqlite);
    let seenMedia: readonly string[] = [];
    const res = await fetchEntryPageFast(h.d1, "raw-and-locked", makePreloadedSite(), {
      contributors: [
        {
          buildStatements: (session) => [session.prepare("SELECT 1 AS t")],
          afterBatch: async (_session, ctx) => {
            seenMedia = ctx.mediaUrls;
          },
        },
      ],
    });
    const entry = mustBuilt(res).entry;

    expect(entry.allowRawHtml).toBe(true);
    expect(entry.isProtected).toBe(true);
    expect(entry.passwordHint).toBe("raw-hint");
    expect(entry.renderedHtml).toBe("");
    expect(entry.contentMd).toBe("");
    expect(entry.summary).toBe("");
    expect(seenMedia).not.toContain("/blob/raw-secret.png");
  });
});

describe("contributor missing-table fault isolation", () => {
  test("unmigrated plugin contributor degrades cleanly while healthy contributor data and password protection are preserved", async () => {
    const sqlite = createSqliteDb();
    const entryId = addEntry(sqlite, {
      slug: "isolated-secret",
      passwordHash: "secret-hash-xyz",
      passwordHint: "keep-hint",
      coverImage: "/cover-iso.png",
      translations: [{ locale: "zh-CN", title: "Protected", html: "<p>SECRET BODY</p>" }],
    });
    const h = createHarness(sqlite);
    const warnings: unknown[][] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args);
    };
    try {
      let failingParsed = false;
      const healthy: FastBatchContributor = {
        buildStatements: (session) => [
          session.prepare("SELECT 'healthy-val' AS label"),
          session.prepare("SELECT 42 AS pv"),
        ],
        parseResults: (results, offset, state, _v, count) => {
          expect(offset).toBe(0);
          expect(count).toBe(2);
          const pvRow = results[offset + 1]?.results?.[0] as { pv?: number } | undefined;
          state.stats = { entryId, pv: pvRow?.pv ?? 0, uv: 9 };
          state.extras = { ...(state.extras ?? {}), healthy: true };
          return 2;
        },
        afterBatch: async (_session, _ctx, state) => {
          state.extras = { ...(state.extras ?? {}), healthyAfter: true };
        },
      };
      const unmigrated: FastBatchContributor = {
        buildStatements: (session) => [
          session.prepare("SELECT * FROM comment_client_meta WHERE entry_id = 1"),
        ],
        parseResults: () => {
          failingParsed = true;
          return 1;
        },
      };
      const unmigratedAfter: FastBatchContributor = {
        afterBatch: async (session) => {
          await session.prepare("SELECT * FROM entry_custom_fields WHERE entry_id = 1").all();
        },
      };

      const res = await fetchEntryPageFast(h.d1, "isolated-secret", makePreloadedSite(), {
        contributors: [healthy, unmigrated, unmigratedAfter],
      });
      const built = mustBuilt(res);

      expect(built.entry.id).toBe(entryId);
      expect(built.entry.isProtected).toBe(true);
      expect(built.entry.passwordHint).toBe("keep-hint");
      expect(built.entry.renderedHtml).toBe("");
      expect(built.stats).toEqual({ entryId, pv: 42, uv: 9 });
      expect(res.extras).toEqual({ healthy: true, healthyAfter: true });
      expect(failingParsed).toBe(false);
      expect(warnings.length).toBeGreaterThanOrEqual(2);
    } finally {
      console.warn = origWarn;
    }
  });

  test("unmigrated plugin contributor combined with missing allow_raw_html still preserves password protection", async () => {
    const sqlite = createSqliteDb();
    addEntry(sqlite, {
      slug: "iso-no-raw",
      passwordHash: "hash-keep",
      passwordHint: "hint-keep",
      allowRawHtml: 1,
      translations: [{ locale: "zh-CN", html: "<p>HIDDEN</p>" }],
    });
    sqlite.exec("ALTER TABLE entries DROP COLUMN allow_raw_html");
    const h = createHarness(sqlite);
    const origWarn = console.warn;
    console.warn = () => {};
    try {
      const res = await fetchEntryPageFast(h.d1, "iso-no-raw", makePreloadedSite(), {
        contributors: [
          {
            buildStatements: (session) => [
              session.prepare("SELECT * FROM entry_custom_fields WHERE entry_id = 1"),
            ],
          },
          {
            buildStatements: (session) => [session.prepare("SELECT 7 AS uv")],
            parseResults: (results, offset, state) => {
              const uv = (results[offset]?.results?.[0] as { uv?: number } | undefined)?.uv ?? 0;
              state.stats = { entryId: state.entryId ?? 0, pv: 10, uv };
              return 1;
            },
          },
        ],
      });
      const built = mustBuilt(res);
      expect(built.entry.isProtected).toBe(true);
      expect(built.entry.passwordHint).toBe("hint-keep");
      expect(built.entry.renderedHtml).toBe("");
      expect(built.stats.uv).toBe(7);
    } finally {
      console.warn = origWarn;
    }
  });

  test("core entries table missing still returns buildEntry()=>null even with contributors", async () => {
    const sqlite = createSqliteDb();
    sqlite.exec("DROP TABLE entries");
    const h = createHarness(sqlite);
    const res = await fetchEntryPageFast(h.d1, "missing", makePreloadedSite(), {
      contributors: [
        {
          buildStatements: (session) => [session.prepare("SELECT 1 AS ok")],
        },
      ],
    });
    expect(res.buildEntry("zh-CN")).toBeNull();
  });

  test("non-missing-table error from a contributor during isolation or afterBatch still rejects", async () => {
    const sqlite = createSqliteDb();
    addEntry(sqlite, {
      slug: "locked-contrib",
      coverImage: "/cover-lock.png",
      translations: [{ locale: "zh-CN" }],
    });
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
        fetchEntryPageFast(h.d1, "locked-contrib", makePreloadedSite(), {
          contributors: [
            {
              buildStatements: (session) => [
                session.prepare("SELECT * FROM comment_client_meta WHERE entry_id = 1"),
              ],
            },
            {
              buildStatements: () => [brokenStmt],
            },
          ],
        }),
      ).rejects.toThrow("D1_ERROR: database is locked");

      await expect(
        fetchEntryPageFast(h.d1, "locked-contrib", makePreloadedSite(), {
          contributors: [
            {
              afterBatch: async () => {
                throw new Error("D1_ERROR: database is locked");
              },
            },
          ],
        }),
      ).rejects.toThrow("D1_ERROR: database is locked");
    } finally {
      console.warn = origWarn;
    }
  });
});
