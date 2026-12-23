import { Database } from "bun:sqlite";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import {
  buildRinArchiveZip,
  type RinArchiveComment,
  type RinArchiveData,
  type RinArchiveFeed,
  type RinArchiveFriend,
  type RinArchiveImageEntry,
} from "../lib/archive.ts";
import {
  exportRinArchiveStream,
  exportRinArchiveZip,
  importRinArchive,
  normalizeSiteUrl,
  normalizeTs,
  parseBoolField,
  parsePositiveFeedId,
  resolveArchiveFeedSlug,
} from "../lib/importer-archive.ts";
import { buildNativeZip, unzipNative } from "../lib/zip-native.ts";

type ArchiveEnv = Parameters<typeof exportRinArchiveStream>[1];
type Stats = Awaited<ReturnType<typeof importRinArchive>>;

const MIGRATION_FILES = [
  "0000_init.sql",
  "0001_moment_translations.sql",
  "0002_entry_translation_order.sql",
  "0003_analytics_timeseries.sql",
  "0004_default_show_untranslated.sql",
  "0005_media_variants.sql",
];

const PNG_A = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 1, 1, 1]);
const PNG_B = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 2, 2, 2, 2]);
const PNG_C = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 3, 3, 3, 3]);
const PNG_D = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 4, 4, 4, 4]);
const NOW = "2025-03-01T12:00:00.000Z";

const openDatabases: Database[] = [];
const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
  while (openDatabases.length > 0) openDatabases.pop()?.close();
});

interface StoredObject {
  body: Uint8Array;
  contentType: string;
}

function setupTestDb() {
  const sqlite = new Database(":memory:");
  openDatabases.push(sqlite);
  for (const file of MIGRATION_FILES) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, `../../../../migrations/${file}`), "utf8"));
  }
  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', 'hash', 'admin', 'active', ?, ?), (2, 'bob', 'Bob', 'hash', 'member', 'active', ?, ?)",
    )
    .run(NOW, NOW, NOW, NOW);
  const d1 = createSqliteD1Mock(sqlite);
  return { sqlite, d1, db: d1, now: NOW };
}

function createMockR2Env(
  d1: D1Database,
  r2Store = new Map<string, StoredObject>(),
  storageEnabled = true,
) {
  const puts: string[] = [];
  const env = {
    DB: d1,
    TASK_QUEUE: {
      send: async () => {},
      sendBatch: async () => {},
    },
    ...(storageEnabled
      ? {
          MEDIA_BUCKET: {
            get: async (key: string) => {
              const hit = r2Store.get(key);
              if (!hit) return null;
              return {
                body: new ReadableStream({
                  start(controller) {
                    controller.enqueue(hit.body);
                    controller.close();
                  },
                }),
                size: hit.body.byteLength,
                arrayBuffer: async () => hit.body.slice().buffer as ArrayBuffer,
                httpMetadata: { contentType: hit.contentType },
                writeHttpMetadata: (h: Headers) => h.set("Content-Type", hit.contentType),
              };
            },
            put: async (
              key: string,
              value: Uint8Array,
              opts?: { httpMetadata?: { contentType?: string } },
            ) => {
              puts.push(key);
              r2Store.set(key, {
                body: new Uint8Array(value),
                contentType: opts?.httpMetadata?.contentType ?? "application/octet-stream",
              });
              return null;
            },
            head: async () => null,
            delete: async (key: string) => {
              r2Store.delete(key);
            },
          } as unknown as R2Bucket,
        }
      : {}),
  };
  return { env: env as unknown as ArchiveEnv, r2Store, puts };
}

function createInstrumentedD1(sqlite: Database) {
  const base = createSqliteD1Mock(sqlite);
  const executedSql: string[] = [];
  const batchSizes: number[] = [];
  const d1 = {
    prepare(query: string) {
      const stmt = base.prepare(query);
      const wrapped = {
        bind(...args: unknown[]) {
          stmt.bind(...(args as []));
          return wrapped;
        },
        first(colName?: string) {
          executedSql.push(query);
          return colName ? stmt.first(colName) : stmt.first();
        },
        all() {
          executedSql.push(query);
          return stmt.all();
        },
        raw() {
          executedSql.push(query);
          return stmt.raw();
        },
        run() {
          executedSql.push(query);
          return stmt.run();
        },
      };
      return wrapped as unknown as D1PreparedStatement;
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]) {
      batchSizes.push(statements.length);
      return base.batch<T>(statements);
    },
  } as unknown as D1Database;
  return { d1, executedSql, batchSizes };
}

function zipFile(bytes: Uint8Array, name = "archive.zip"): File {
  return new File([bytes as unknown as BlobPart], name, { type: "application/zip" });
}

async function buildV1Zip(partial: Partial<RinArchiveData> = {}): Promise<Uint8Array> {
  return buildRinArchiveZip({
    manifest: { version: "rin-export-v1", source: "main", exportedAt: NOW },
    feeds: [],
    moments: [],
    comments: [],
    friends: [],
    images: [],
    imageFiles: new Map(),
    ...partial,
  });
}

async function buildV2ManifestZip(): Promise<Uint8Array> {
  return buildNativeZip([
    {
      name: "manifest.json",
      bytes: new TextEncoder().encode(
        JSON.stringify({ version: "rin-export-v2", source: "next", exportedAt: NOW }),
      ),
      compress: true,
    },
    { name: "comments.json", bytes: new TextEncoder().encode("[]"), compress: true },
    { name: "friends.json", bytes: new TextEncoder().encode("[]"), compress: true },
  ]);
}

async function runImport(
  target: { sqlite: Database; d1: D1Database },
  bytes: Uint8Array,
  options: {
    includeEntries?: boolean;
    includeMoments?: boolean;
    includeFriends?: boolean;
    includeComments?: boolean;
    rawLocale?: string;
    onPublicChange?: () => void;
    env?: ArchiveEnv;
    d1?: D1Database;
    file?: File;
  } = {},
): Promise<Stats> {
  const fallbackR2 = options.env ? null : createMockR2Env(target.d1);
  const d1 = options.d1 ?? target.d1;
  return importRinArchive({
    db: d1,
    d1,
    env: options.env ?? fallbackR2!.env,
    userId: 1,
    file: options.file ?? zipFile(bytes),
    ...(options.rawLocale !== undefined ? { rawLocale: options.rawLocale } : {}),
    includeEntries: options.includeEntries ?? true,
    includeMoments: options.includeMoments ?? true,
    includeFriends: options.includeFriends ?? true,
    includeComments: options.includeComments ?? true,
    ...(options.onPublicChange ? { onPublicChange: options.onPublicChange } : {}),
  });
}

function insertEntry(
  sqlite: Database,
  row: {
    id: number;
    slug: string;
    type?: string;
    status?: string;
    listed?: number;
    coverImage?: string | null;
    createdAt?: string;
  },
) {
  sqlite
    .prepare(
      "INSERT INTO entries (id, slug, type, status, listed, cover_image, author_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)",
    )
    .run(
      row.id,
      row.slug,
      row.type ?? "post",
      row.status ?? "published",
      row.listed ?? 1,
      row.coverImage ?? null,
      row.createdAt ?? NOW,
      row.createdAt ?? NOW,
    );
}

function insertTranslation(
  sqlite: Database,
  row: {
    entryId: number;
    locale: string;
    title: string;
    contentMd: string;
    sortOrder?: number;
    summary?: string;
  },
) {
  sqlite
    .prepare(
      "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, sort_order, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      row.entryId,
      row.locale,
      row.title,
      row.summary ?? "",
      row.contentMd,
      row.sortOrder ?? 0,
      NOW,
    );
}

function insertMediaAsset(sqlite: Database, key: string, url: string, mime = "image/png") {
  sqlite
    .prepare(
      "INSERT INTO media_assets (key, url, mime_type, size_bytes, storage_backend, uploader_id, created_at) VALUES (?, ?, ?, 12, 'r2', 1, ?)",
    )
    .run(key, url, mime, NOW);
}

async function expectArchiveAppError(promise: Promise<unknown>, messageKey: string): Promise<void> {
  let caught: unknown;
  let rejected = false;
  try {
    await promise;
  } catch (err) {
    rejected = true;
    caught = err;
  }
  expect(rejected).toBe(true);
  if (!(caught instanceof Error)) throw new Error("Expected an Error instance");
  const fields = caught as Error & { code?: string; status?: number; messageKey?: string };
  expect(caught.constructor.name).toBe("AppError");
  expect(fields.code).toBe("VALIDATION_ERROR");
  expect(fields.status).toBe(400);
  expect(fields.messageKey).toBe(messageKey);
}

function countRows(sqlite: Database, table: string): number {
  return (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

function hashHex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function semanticSnapshot(sqlite: Database, r2Store: Map<string, StoredObject>) {
  const mediaUrlTokens = new Map<string, string>();
  const mediaRows = sqlite.prepare("SELECT key, url FROM media_assets").all() as Array<{
    key: string;
    url: string;
  }>;
  for (const row of mediaRows) {
    const stored = r2Store.get(row.key);
    mediaUrlTokens.set(row.url, `urn:media:${stored ? hashHex(stored.body) : "missing"}`);
  }
  const normalize = (value: string | null): string | null => {
    if (value === null) return null;
    let out = value;
    for (const [url, token] of mediaUrlTokens) out = out.split(url).join(token);
    return out;
  };

  const entries = sqlite
    .prepare("SELECT id, slug, type, status, listed, cover_image FROM entries ORDER BY slug")
    .all() as Array<{
    id: number;
    slug: string;
    type: string;
    status: string;
    listed: number;
    cover_image: string | null;
  }>;
  const entrySlugById = new Map(entries.map((e) => [e.id, e.slug]));
  const translations = sqlite
    .prepare(
      "SELECT entry_id, locale, title, summary, content_md, sort_order FROM entry_translations",
    )
    .all() as Array<{
    entry_id: number;
    locale: string;
    title: string;
    summary: string;
    content_md: string;
    sort_order: number;
  }>;
  const tagRows = sqlite
    .prepare("SELECT et.entry_id, t.name FROM entry_tags et JOIN tags t ON t.id = et.tag_id")
    .all() as Array<{ entry_id: number; name: string }>;

  return {
    entries: entries.map((e) => ({
      slug: e.slug,
      type: e.type,
      status: e.status,
      listed: e.listed,
      cover: normalize(e.cover_image),
    })),
    translations: translations
      .map((t) => ({
        slug: entrySlugById.get(t.entry_id),
        locale: t.locale,
        title: t.title,
        summary: t.summary,
        content: normalize(t.content_md),
        sortOrder: t.sort_order,
      }))
      .sort((a, b) => `${a.slug}:${a.sortOrder}`.localeCompare(`${b.slug}:${b.sortOrder}`)),
    tags: tagRows
      .map((t) => ({ slug: entrySlugById.get(t.entry_id), name: t.name }))
      .sort((a, b) => `${a.slug}:${a.name}`.localeCompare(`${b.slug}:${b.name}`)),
    moments: (
      sqlite
        .prepare("SELECT content_md, media_json, translations_json FROM moments")
        .all() as Array<{
        content_md: string;
        media_json: string;
        translations_json: string;
      }>
    ).map((m) => ({
      content: normalize(m.content_md),
      media: (JSON.parse(m.media_json) as string[]).map(normalize),
      translations: JSON.parse(m.translations_json) as Record<string, unknown>,
    })),
    friends: (
      sqlite
        .prepare("SELECT name, site_url, avatar_url, rss_url, status, sort_order FROM friends")
        .all() as Array<{
        name: string;
        site_url: string;
        avatar_url: string;
        rss_url: string | null;
        status: string;
        sort_order: number;
      }>
    ).map((f) => ({ ...f, avatar_url: normalize(f.avatar_url) })),
    comments: (
      sqlite
        .prepare(
          "SELECT c.id, c.entry_id, c.user_id, c.parent_id, c.guest_name, c.guest_website, c.content, c.status, e.slug FROM comments c JOIN entries e ON e.id = c.entry_id",
        )
        .all() as Array<{
        id: number;
        entry_id: number;
        user_id: number | null;
        parent_id: number | null;
        guest_name: string;
        guest_website: string;
        content: string;
        status: string;
        slug: string;
      }>
    ).map((c) => ({
      entrySlug: c.slug,
      userId: c.user_id,
      parentId: c.parent_id,
      guestName: c.guest_name,
      guestWebsite: c.guest_website,
      content: c.content,
      status: c.status,
    })),
  };
}

function seedRichSource() {
  const source = setupTestDb();
  const r2Store = new Map<string, StoredObject>([
    ["uploads/cover-a.png", { body: PNG_A, contentType: "image/png" }],
    ["uploads/body-a.png", { body: PNG_B, contentType: "image/png" }],
    ["uploads/moment-a.png", { body: PNG_C, contentType: "image/png" }],
    ["uploads/friend-a.png", { body: PNG_D, contentType: "image/png" }],
  ]);
  const inlineBytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 9, 9, 9, 9]);
  const inlineB64 = Buffer.from(inlineBytes).toString("base64");
  for (const key of ["cover-a.png", "body-a.png", "moment-a.png", "friend-a.png"]) {
    insertMediaAsset(source.sqlite, `uploads/${key}`, `/blob/uploads/${key}`);
  }
  source.sqlite
    .prepare(
      "INSERT INTO tags (id, slug, name, created_at) VALUES (1, 'typescript', 'TypeScript', ?), (2, 'edge', 'Edge', ?)",
    )
    .run(NOW, NOW);
  source.sqlite
    .prepare("INSERT INTO entry_tags (entry_id, tag_id, created_at) VALUES (1, 1, ?), (1, 2, ?)")
    .run(NOW, NOW);

  insertEntry(source.sqlite, {
    id: 1,
    slug: "post-a",
    type: "post",
    status: "published",
    coverImage: "/blob/uploads/cover-a.png",
    createdAt: "2025-01-01T08:00:00.000Z",
  });
  insertTranslation(source.sqlite, {
    entryId: 1,
    locale: "zh-CN",
    title: "文章 A",
    summary: "摘要",
    contentMd: `正文 ![inline](data:image/png;base64,${inlineB64}) 再 ![inline2](data:image/png;base64,${inlineB64}) 图 ![body](/blob/uploads/body-a.png)`,
    sortOrder: 0,
  });
  insertTranslation(source.sqlite, {
    entryId: 1,
    locale: "en",
    title: "Post A",
    summary: "Summary A",
    contentMd: "English body without images",
    sortOrder: 1,
  });

  insertEntry(source.sqlite, { id: 2, slug: "draft-post", status: "draft", listed: 0 });
  insertTranslation(source.sqlite, {
    entryId: 2,
    locale: "zh-CN",
    title: "草稿",
    contentMd: "Draft body",
    sortOrder: 0,
  });

  insertEntry(source.sqlite, { id: 3, slug: "about", type: "page", status: "published" });
  insertTranslation(source.sqlite, {
    entryId: 3,
    locale: "en",
    title: "About",
    contentMd: "About page body",
    sortOrder: 0,
  });

  source.sqlite
    .prepare(
      "INSERT INTO moments (id, author_id, content_md, rendered_html, media_json, translations_json, created_at, updated_at) VALUES (1, 1, ?, '<p>m</p>', ?, ?, ?, ?)",
    )
    .run(
      "Moment ![m](/blob/uploads/moment-a.png)",
      JSON.stringify(["/blob/uploads/moment-a.png"]),
      JSON.stringify({ en: { contentMd: "English moment body" } }),
      "2025-02-01T10:00:00.000Z",
      NOW,
    );

  const friendInsert = source.sqlite.prepare(
    "INSERT INTO friends (name, description, avatar_url, site_url, rss_url, status, sort_order, created_at, updated_at) VALUES (?, '', '/blob/uploads/friend-a.png', ?, ?, ?, ?, ?, ?)",
  );
  friendInsert.run(
    "Alpha",
    "https://alpha.example",
    "https://alpha.example/feed.xml",
    "approved",
    2,
    NOW,
    NOW,
  );
  friendInsert.run("Beta", "https://beta.example", null, "pending", 1, NOW, NOW);
  friendInsert.run("Gamma", "https://gamma.example", null, "rejected", 3, NOW, NOW);

  source.sqlite
    .prepare(
      "INSERT INTO comments (id, entry_id, user_id, parent_id, guest_name, guest_email, guest_website, content, status, created_at, updated_at) VALUES (1, 1, 2, NULL, '', '', '', 'Author root comment', 'approved', ?, ?), (2, 1, NULL, 1, 'GuestChild', 'g@example.com', 'https://guest.example', 'Guest reply', 'pending', ?, ?), (3, 1, NULL, NULL, 'SpamBot', '', '', 'Spam message', 'spam', ?, ?)",
    )
    .run(
      "2025-02-02T00:00:01.000Z",
      NOW,
      "2025-02-02T00:00:02.000Z",
      NOW,
      "2025-02-02T00:00:03.000Z",
      NOW,
    );

  return { ...source, r2Store };
}

function describeR2EnvForTarget(target: ReturnType<typeof setupTestDb>) {
  const store = new Map<string, StoredObject>();
  const mock = createMockR2Env(target.d1, store);
  return { ...mock, store };
}

describe("Track 1 — Spec & Invariant (strict contract)", () => {
  test("round-trips posts, pages, translations, tags, moments, friends, comments and media", async () => {
    const source = seedRichSource();
    const zipBytes = await exportRinArchiveZip(
      source.db,
      createMockR2Env(source.d1, source.r2Store).env,
    );
    const target = setupTestDb();
    const r2 = describeR2EnvForTarget(target);
    let publicChanges = 0;

    const stats = await runImport(target, zipBytes, {
      env: r2.env,
      onPublicChange: () => {
        publicChanges += 1;
      },
    });

    expect(stats).toEqual({
      importedEntries: 3,
      importedMoments: 1,
      importedFriends: 3,
      importedComments: 3,
      importedMedia: 5,
      skipped: 0,
      errors: [],
    });
    expect(publicChanges).toBe(1);
    expect(r2.puts).toHaveLength(5);
    expect(countRows(target.sqlite, "media_assets")).toBe(5);

    const entryRows = target.sqlite
      .prepare("SELECT id, slug, type, status, listed, cover_image FROM entries ORDER BY id")
      .all() as Array<{
      id: number;
      slug: string;
      type: string;
      status: string;
      listed: number;
      cover_image: string | null;
    }>;
    expect(entryRows.map((e) => [e.slug, e.type, e.status, e.listed])).toEqual([
      ["about", "page", "published", 1],
      ["draft-post", "post", "draft", 0],
      ["post-a", "post", "published", 1],
    ]);
    const postA = entryRows.find((e) => e.slug === "post-a")!;
    expect(postA.cover_image).toMatch(/^\/blob\/uploads\//);
    expect(entryRows.find((e) => e.slug === "draft-post")?.cover_image).toBeNull();

    const trs = target.sqlite
      .prepare(
        "SELECT locale, title, summary, content_md, sort_order FROM entry_translations WHERE entry_id = ? ORDER BY sort_order",
      )
      .all(postA.id) as Array<{
      locale: string;
      title: string;
      summary: string;
      content_md: string;
      sort_order: number;
    }>;
    expect(trs.map((t) => [t.locale, t.title, t.sort_order])).toEqual([
      ["zh-CN", "文章 A", 0],
      ["en", "Post A", 1],
    ]);
    expect(trs[0]!.content_md).not.toContain("data:image/");
    expect(trs[0]!.content_md).not.toContain("./000");
    const bodyUrls = [...trs[0]!.content_md.matchAll(/\/blob\/uploads\/[^\s)]+/g)].map((m) => m[0]);
    expect(new Set(bodyUrls).size).toBe(2);
    expect(postA.cover_image).not.toBe(bodyUrls[0]);

    const tagNames = (
      target.sqlite
        .prepare(
          "SELECT t.name FROM entry_tags et JOIN tags t ON t.id = et.tag_id WHERE et.entry_id = ?",
        )
        .all(postA.id) as Array<{ name: string }>
    )
      .map((t) => t.name)
      .sort();
    expect(tagNames).toEqual(["Edge", "TypeScript"]);

    const moment = target.sqlite
      .prepare("SELECT content_md, media_json, translations_json, created_at FROM moments")
      .get() as {
      content_md: string;
      media_json: string;
      translations_json: string;
      created_at: string;
    };
    expect(moment.content_md).toMatch(/^Moment !\[m\]\(\/blob\/uploads\//);
    expect(JSON.parse(moment.media_json)[0]).toMatch(/^\/blob\/uploads\//);
    expect(JSON.parse(moment.translations_json)).toEqual({
      en: { contentMd: "English moment body", renderedHtml: "" },
    });
    expect(moment.created_at).toBe("2025-02-01T10:00:00.000Z");

    const friends = target.sqlite
      .prepare("SELECT name, status, sort_order, rss_url FROM friends ORDER BY sort_order")
      .all();
    expect(friends).toEqual([
      { name: "Beta", status: "pending", sort_order: 1, rss_url: null },
      {
        name: "Alpha",
        status: "approved",
        sort_order: 2,
        rss_url: "https://alpha.example/feed.xml",
      },
      { name: "Gamma", status: "rejected", sort_order: 3, rss_url: null },
    ]);

    const comments = target.sqlite
      .prepare(
        "SELECT id, user_id, parent_id, guest_name, status, content FROM comments ORDER BY id",
      )
      .all() as Array<{
      id: number;
      user_id: number | null;
      parent_id: number | null;
      guest_name: string;
      status: string;
      content: string;
    }>;
    const root = comments.find((c) => c.content === "Author root comment")!;
    const child = comments.find((c) => c.content === "Guest reply")!;
    const spam = comments.find((c) => c.content === "Spam message")!;
    expect(root.user_id).toBe(2);
    expect(root.guest_name).toBe("");
    expect(root.status).toBe("approved");
    expect(child.parent_id).toBe(root.id);
    expect(child.guest_name).toBe("GuestChild");
    expect(child.status).toBe("pending");
    expect(spam.status).toBe("rejected");
  });

  test("stream and ZIP exports have equivalent entries and round-trip identically", async () => {
    const source = seedRichSource();
    const stream = await exportRinArchiveStream(
      source.db,
      createMockR2Env(source.d1, source.r2Store).env,
    );
    const streamBytes = new Uint8Array(await new Response(stream).arrayBuffer());
    const zipBytes = await exportRinArchiveZip(
      source.db,
      createMockR2Env(source.d1, source.r2Store).env,
    );

    const streamEntries = await unzipNative(streamBytes);
    const zipEntries = await unzipNative(zipBytes);
    expect(Object.keys(streamEntries).sort()).toEqual(Object.keys(zipEntries).sort());
    for (const key of Object.keys(streamEntries)) {
      if (key === "manifest.json") continue;
      expect(streamEntries[key]).toEqual(zipEntries[key]);
    }
    expect(JSON.parse(Buffer.from(streamEntries["manifest.json"]!).toString("utf8"))).toMatchObject(
      {
        version: "rin-export-v2",
      },
    );

    const targetA = setupTestDb();
    const targetB = setupTestDb();
    const r2A = describeR2EnvForTarget(targetA);
    const r2B = describeR2EnvForTarget(targetB);
    const statsA = await runImport(targetA, streamBytes, { env: r2A.env });
    const statsB = await runImport(targetB, zipBytes, { env: r2B.env });
    expect(statsA).toEqual(statsB);
    expect(statsA.importedEntries).toBe(3);
    expect(semanticSnapshot(targetA.sqlite, r2A.store)).toEqual(
      semanticSnapshot(targetB.sqlite, r2B.store),
    );
  });

  test("re-import skips existing slugs, moments, normalized friend URLs and comments idempotently", async () => {
    const zipBytes = await buildV1Zip({
      feeds: [
        {
          id: 11,
          slug: "hello",
          title: "Hello",
          content: "Body",
          status: "published",
          createdAt: "2025-01-10T00:00:00Z",
        },
      ],
      moments: [
        { content: "Same moment", createdAt: "2025-01-11T08:00:00Z" },
        { content: "Same moment", createdAt: "2025-01-12T08:00:00Z" },
      ],
      friends: [
        {
          name: "Site",
          avatar: "https://site.example/a.png",
          url: "https://EXAMPLE.com/Blog/",
          status: "approved",
        },
        {
          name: "Site duplicate",
          avatar: "https://site.example/a.png",
          url: "https://example.com/blog",
          status: "approved",
        },
      ],
      comments: [
        {
          id: 1,
          feedId: 11,
          entrySlug: "hello",
          content: "First!",
          createdAt: "2025-01-13T00:00:00Z",
        },
      ],
    });
    const target = setupTestDb();
    target.sqlite
      .prepare(
        "INSERT INTO friends (name, avatar_url, site_url, status, created_at, updated_at) VALUES ('Existing', 'https://site.example/a.png', 'https://example.com/blog/', 'approved', ?, ?)",
      )
      .run(NOW, NOW);

    let firstPublic = 0;
    const first = await runImport(target, zipBytes, { onPublicChange: () => (firstPublic += 1) });
    expect(first).toMatchObject({
      importedEntries: 1,
      importedMoments: 2,
      importedFriends: 0,
      importedComments: 1,
    });
    expect(first.skipped).toBeGreaterThanOrEqual(2);
    expect(firstPublic).toBe(1);
    const countsAfterFirst = {
      entries: countRows(target.sqlite, "entries"),
      moments: countRows(target.sqlite, "moments"),
      friends: countRows(target.sqlite, "friends"),
      comments: countRows(target.sqlite, "comments"),
    };

    let secondPublic = 0;
    const instrumented = createInstrumentedD1(target.sqlite);
    const second = await runImport(target, zipBytes, {
      d1: instrumented.d1,
      onPublicChange: () => (secondPublic += 1),
    });
    expect(second).toMatchObject({
      importedEntries: 0,
      importedMoments: 0,
      importedFriends: 0,
      importedComments: 0,
      importedMedia: 0,
    });
    expect(second.skipped).toBe(6);
    expect(secondPublic).toBe(0);
    expect({
      entries: countRows(target.sqlite, "entries"),
      moments: countRows(target.sqlite, "moments"),
      friends: countRows(target.sqlite, "friends"),
      comments: countRows(target.sqlite, "comments"),
    }).toEqual(countsAfterFirst);
  });

  test("disabled scope flags skip sections without inserts, uploads or onPublicChange", async () => {
    const pngPath = "media/shared.png";
    const zipBytes = await buildV1Zip({
      feeds: [
        {
          id: 1,
          slug: "disabled-post",
          title: "Disabled",
          content: `![img](${pngPath})`,
          status: "published",
        },
      ],
      moments: [{ content: "Disabled moment", mediaUrls: [pngPath] }],
      friends: [
        {
          name: "Disabled friend",
          avatar: pngPath,
          url: "https://disabled.example",
          status: "approved",
        },
      ],
      comments: [
        { feedId: 1, entrySlug: "disabled-post", content: "Disabled comment", status: "approved" },
      ],
      images: [{ path: pngPath, originalUrl: pngPath, mimeType: "image/png" }],
      imageFiles: new Map([[pngPath, PNG_A]]),
    });
    const target = setupTestDb();
    const r2 = describeR2EnvForTarget(target);
    const instrumented = createInstrumentedD1(target.sqlite);
    let publicChanges = 0;

    const stats = await runImport(target, zipBytes, {
      d1: instrumented.d1,
      env: r2.env,
      includeEntries: false,
      includeMoments: false,
      includeFriends: false,
      includeComments: false,
      onPublicChange: () => {
        publicChanges += 1;
      },
    });

    expect(stats).toEqual({
      importedEntries: 0,
      importedMoments: 0,
      importedFriends: 0,
      importedComments: 0,
      importedMedia: 0,
      skipped: 0,
      errors: [],
    });
    expect(publicChanges).toBe(0);
    expect(r2.puts).toEqual([]);
    for (const table of ["entries", "moments", "friends", "comments", "media_assets"]) {
      expect(countRows(target.sqlite, table)).toBe(0);
    }

    const onlyMoments = await runImport(target, zipBytes, {
      env: r2.env,
      includeEntries: false,
      includeMoments: true,
      includeFriends: false,
      includeComments: false,
    });
    expect(onlyMoments.importedMoments).toBe(1);
    expect(countRows(target.sqlite, "moments")).toBe(1);
    expect(countRows(target.sqlite, "entries")).toBe(0);
    expect(countRows(target.sqlite, "friends")).toBe(0);
  });

  test("each scope flag independently disables its own section", async () => {
    const archive: Partial<RinArchiveData> = {
      feeds: [{ id: 10, slug: "matrix-post", title: "Matrix", status: "published" }],
      moments: [{ content: "Matrix moment" }],
      friends: [
        {
          name: "Matrix friend",
          avatar: "https://matrix.example/a.png",
          url: "https://matrix.example",
          status: "approved",
        },
      ],
      comments: [
        { feedId: 10, entrySlug: "matrix-post", content: "Matrix comment", status: "approved" },
      ],
    };
    const zipBytes = await buildV1Zip(archive);
    const cases = [
      {
        flags: { includeEntries: false },
        counts: { entries: 0, moments: 1, friends: 1, comments: 0 },
      },
      {
        flags: { includeMoments: false },
        counts: { entries: 1, moments: 0, friends: 1, comments: 1 },
      },
      {
        flags: { includeFriends: false },
        counts: { entries: 1, moments: 1, friends: 0, comments: 1 },
      },
      {
        flags: { includeComments: false },
        counts: { entries: 1, moments: 1, friends: 1, comments: 0 },
      },
    ];
    for (const { flags, counts } of cases) {
      const target = setupTestDb();
      const stats = await runImport(target, zipBytes, flags);
      expect(countRows(target.sqlite, "entries")).toBe(counts.entries);
      expect(countRows(target.sqlite, "moments")).toBe(counts.moments);
      expect(countRows(target.sqlite, "friends")).toBe(counts.friends);
      expect(countRows(target.sqlite, "comments")).toBe(counts.comments);
      expect(stats.importedEntries).toBe(counts.entries);
      expect(stats.importedMoments).toBe(counts.moments);
      expect(stats.importedFriends).toBe(counts.friends);
      expect(stats.importedComments).toBe(counts.comments);
    }
  });

  test("export handles absent optional tables without throwing", async () => {
    const cases = [
      { table: "comments", expected: { importedEntries: 1, importedComments: 0 } },
      { table: "friends", expected: { importedEntries: 1, importedFriends: 0 } },
      { table: "moments", expected: { importedEntries: 1, importedMoments: 0 } },
      { table: "media_assets", expected: { importedEntries: 1, importedMedia: 0 } },
      { table: "entry_tags", expected: { importedEntries: 1 } },
      {
        table: "entries",
        expected: { importedEntries: 0, importedMoments: 1, importedFriends: 1 },
      },
    ];
    for (const { table, expected } of cases) {
      const source = setupTestDb();
      insertEntry(source.sqlite, { id: 1, slug: `keep-${table}` });
      insertTranslation(source.sqlite, {
        entryId: 1,
        locale: "en",
        title: "Keep",
        contentMd: "Body",
      });
      source.sqlite.prepare("INSERT INTO tags (id, slug, name) VALUES (1, 't', 'T')").run();
      source.sqlite.prepare("INSERT INTO entry_tags (entry_id, tag_id) VALUES (1, 1)").run();
      source.sqlite
        .prepare(
          "INSERT INTO comments (entry_id, content, status, created_at, updated_at) VALUES (1, 'c', 'approved', ?, ?)",
        )
        .run(NOW, NOW);
      source.sqlite
        .prepare(
          "INSERT INTO moments (author_id, content_md, rendered_html, created_at, updated_at) VALUES (1, 'm', '', ?, ?)",
        )
        .run(NOW, NOW);
      source.sqlite
        .prepare(
          "INSERT INTO friends (name, avatar_url, site_url, status, created_at, updated_at) VALUES ('f', 'https://f.example/a.png', 'https://f.example', 'approved', ?, ?)",
        )
        .run(NOW, NOW);
      insertMediaAsset(source.sqlite, `uploads/${table}.png`, `/blob/uploads/${table}.png`);

      source.sqlite.exec(`DROP TABLE ${table}`);
      const stream = await exportRinArchiveStream(source.db, createMockR2Env(source.d1).env);
      const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
      const entries = await unzipNative(bytes);
      expect(JSON.parse(Buffer.from(entries["manifest.json"]!).toString("utf8")).version).toBe(
        "rin-export-v2",
      );

      const target = setupTestDb();
      const stats = await runImport(target, bytes, { includeComments: table !== "comments" });
      for (const [key, value] of Object.entries(expected)) {
        expect(stats[key as keyof Stats]).toBe(value);
      }
    }
  });

  test("sanitizes malicious SVGs, rejects fake SVG payloads, deduplicates SHA-256 and skips unreferenced images", async () => {
    const goodSvgPath = "media/evil.svg";
    const fakeSvgPath = "media/fake-by-ext.svg";
    const fakeMimePath = "media/fake-by-mime.png";
    const fakePlainPath = "media/fake-plain.svg";
    const fakeDivPath = "media/fake-div.svg";
    const goodPngPath = "media/good.png";
    const unusedPath = "media/unused.png";
    const dupPngPath = "media/dup.png";
    const maliciousSvg = new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><a href="javascript:alert(3)"><rect width="10" height="10"/></a></svg>',
    );
    const images: RinArchiveImageEntry[] = [
      { path: goodSvgPath, originalUrl: "/img/evil", mimeType: "image/svg+xml" },
      { path: fakeSvgPath, originalUrl: "/img/fake-ext", mimeType: "image/svg+xml" },
      { path: fakeMimePath, originalUrl: "/img/fake-mime", mimeType: "image/svg+xml" },
      { path: fakePlainPath, originalUrl: "/img/fake-plain", mimeType: "image/svg+xml" },
      { path: fakeDivPath, originalUrl: "/img/fake-div", mimeType: "image/svg+xml" },
      { path: goodPngPath, originalUrl: "/img/good", mimeType: "image/png" },
      { path: dupPngPath, originalUrl: "/img/dup", mimeType: "image/png" },
      { path: unusedPath, originalUrl: "/img/unused", mimeType: "image/png" },
    ];
    const zipBytes = await buildV1Zip({
      feeds: [
        {
          id: 1,
          slug: "svg-test",
          title: "SVG Test",
          content:
            "![a](/img/evil) ![b](/img/fake-ext) ![c](/img/fake-mime) ![p](/img/fake-plain) ![v](/img/fake-div) ![d](/img/good) ![e](/img/dup)",
        },
      ],
      images,
      imageFiles: new Map<string, Uint8Array>([
        [goodSvgPath, maliciousSvg],
        [fakeSvgPath, new TextEncoder().encode("<script>alert(3)</script>")],
        [fakeMimePath, new TextEncoder().encode("<html>not an svg</html>")],
        [fakePlainPath, new TextEncoder().encode("plain text")],
        [fakeDivPath, new TextEncoder().encode("<div>not svg</div>")],
        [goodPngPath, PNG_A],
        [dupPngPath, PNG_A],
        [unusedPath, PNG_C],
      ]),
    });

    const target = setupTestDb();
    const r2 = describeR2EnvForTarget(target);
    const stats = await runImport(target, zipBytes, {
      env: r2.env,
      includeMoments: false,
      includeFriends: false,
      includeComments: false,
    });

    expect(stats.importedMedia).toBe(2);
    expect(stats.errors).toHaveLength(4);
    expect(stats.errors.some((e) => e.includes(fakeSvgPath))).toBe(true);
    expect(stats.errors.some((e) => e.includes(fakeMimePath))).toBe(true);
    expect(stats.errors.some((e) => e.includes(fakePlainPath))).toBe(true);
    expect(stats.errors.some((e) => e.includes(fakeDivPath))).toBe(true);
    expect(r2.puts).toHaveLength(2);
    expect(countRows(target.sqlite, "media_assets")).toBe(2);

    const storedRaw = [...r2.store.values()].map((obj) => obj.body);
    const storedBodies = storedRaw.map((b) => new TextDecoder().decode(b));
    const svgBody = storedBodies.find((s) => s.includes("<svg"))!;
    expect(svgBody).toBeDefined();
    expect(svgBody).not.toContain("<script");
    expect(svgBody).not.toContain("onload");
    expect(svgBody).not.toContain("javascript:");
    expect(
      storedRaw.some((b) => b.byteLength === PNG_C.byteLength && b.every((v, i) => v === PNG_C[i])),
    ).toBe(false);

    const md = (
      target.sqlite
        .prepare("SELECT content_md FROM entry_translations WHERE entry_id = 1")
        .get() as { content_md: string }
    ).content_md;
    expect(md).not.toContain("/img/good");
    expect(md).not.toContain("/img/dup");
    expect(md).toContain("/img/fake-ext");
    expect(md).toContain("/img/fake-plain");
    expect(md).toContain("/img/fake-div");
    const mediaUrls = (
      target.sqlite.prepare("SELECT url FROM media_assets").all() as Array<{ url: string }>
    ).map((r) => r.url);
    const imageUrlsInMd = [...md.matchAll(/\/blob\/uploads\/[^\s)]+/g)].map((m) => m[0]);
    expect(new Set(imageUrlsInMd).size).toBe(2);
    for (const url of imageUrlsInMd) expect(mediaUrls).toContain(url);
  });

  test("only uploads media referenced by enabled scopes, never unused manifest images", async () => {
    const imgEntry = "https://cdn.example.com/entry.png";
    const imgMoment = "https://cdn.example.com/moment.png";
    const imgFriend = "https://cdn.example.com/friend.png";
    const imgUnused = "https://cdn.example.com/unused.png";
    const zipBytes = await buildV1Zip({
      feeds: [{ id: 1, slug: "scope", title: "Scope", content: `![e](${imgEntry})` }],
      moments: [{ content: "Scope moment", mediaUrls: [imgMoment] }],
      friends: [{ name: "Scope friend", avatar: imgFriend, url: "https://scope.example" }],
      images: [
        { path: "media/e.png", originalUrl: imgEntry, mimeType: "image/png" },
        { path: "media/m.png", originalUrl: imgMoment, mimeType: "image/png" },
        { path: "media/f.png", originalUrl: imgFriend, mimeType: "image/png" },
        { path: "media/u.png", originalUrl: imgUnused, mimeType: "image/png" },
      ],
      imageFiles: new Map([
        ["media/e.png", PNG_A],
        ["media/m.png", PNG_B],
        ["media/f.png", PNG_C],
        ["media/u.png", PNG_A],
      ]),
    });

    const friendOnly = setupTestDb();
    const r2A = describeR2EnvForTarget(friendOnly);
    const statsA = await runImport(friendOnly, zipBytes, {
      env: r2A.env,
      includeEntries: false,
      includeMoments: false,
      includeFriends: true,
      includeComments: false,
    });
    expect(statsA.importedMedia).toBe(1);
    expect(r2A.puts).toHaveLength(1);
    expect(countRows(friendOnly.sqlite, "media_assets")).toBe(1);

    const allEnabled = setupTestDb();
    const r2B = describeR2EnvForTarget(allEnabled);
    const statsB = await runImport(allEnabled, zipBytes, { env: r2B.env });
    expect(statsB.importedMedia).toBe(3);
    expect(r2B.puts).toHaveLength(3);
  });

  test("deduplicates identical images across folders by SHA-256", async () => {
    const zipBytes = await buildNativeZip([
      {
        name: "posts/one/index.md",
        bytes: new TextEncoder().encode("---\ntitle: One\nslug: one\n---\n\n![x](./pic.png)\n"),
        compress: true,
      },
      { name: "posts/one/pic.png", bytes: PNG_B, compress: false },
      {
        name: "posts/two/index.md",
        bytes: new TextEncoder().encode("---\ntitle: Two\nslug: two\n---\n\n![x](./pic.png)\n"),
        compress: true,
      },
      { name: "posts/two/pic.png", bytes: PNG_B, compress: false },
    ]);
    const target = setupTestDb();
    const r2 = describeR2EnvForTarget(target);
    const stats = await runImport(target, zipBytes, {
      env: r2.env,
      includeMoments: false,
      includeFriends: false,
      includeComments: false,
    });
    expect(stats.importedMedia).toBe(1);
    expect(stats.importedEntries).toBe(2);
    expect(r2.puts).toHaveLength(1);
    const bodies = (
      target.sqlite.prepare("SELECT content_md FROM entry_translations").all() as Array<{
        content_md: string;
      }>
    ).map((r) => r.content_md);
    expect(new Set(bodies).size).toBe(1);
  });

  test("no R2 or S3 records an error, keeps original URLs and skips uploads without throwing", async () => {
    const zipBytes = await buildV1Zip({
      feeds: [{ id: 1, slug: "no-store", title: "No Store", content: "![x](assets/p.png)" }],
      images: [{ path: "assets/p.png", originalUrl: "assets/p.png", mimeType: "image/png" }],
      imageFiles: new Map([["assets/p.png", PNG_A]]),
    });
    const target = setupTestDb();
    const noStorage = createMockR2Env(target.d1, new Map(), false);
    const stats = await runImport(target, zipBytes, {
      env: noStorage.env,
      includeMoments: false,
      includeFriends: false,
      includeComments: false,
    });
    expect(stats.importedEntries).toBe(1);
    expect(stats.importedMedia).toBe(0);
    expect(stats.errors.some((e) => /No R2 or S3 media storage configured/.test(e))).toBe(true);
    expect(countRows(target.sqlite, "media_assets")).toBe(0);
    const md = (
      target.sqlite
        .prepare("SELECT content_md FROM entry_translations WHERE entry_id = 1")
        .get() as { content_md: string }
    ).content_md;
    expect(md).toContain("assets/p.png");
  });

  test("sanitizes guest comment websites against unsafe and control-char obfuscated schemes", async () => {
    const target = setupTestDb();
    insertEntry(target.sqlite, { id: 5, slug: "existing" });
    const websites: Array<[string, string, string]> = [
      ["js", "javascript:alert(1)", ""],
      ["data", "data:text/html,<script>alert(1)</script>", ""],
      ["vbs", "vbscript:msgbox(1)", ""],
      ["tab", "java\tscript:alert(1)", ""],
      ["newline", "java\nscript:alert(1)", ""],
      ["nul", "\u0000javascript:alert(1)", ""],
      ["del", "java\u007fscript:alert(1)", ""],
      ["https", "https://alice.example/blog", "https://alice.example/blog"],
      ["http", "http://bob.example", "http://bob.example/"],
      ["upper", "  HTTPS://CHARLIE.EXAMPLE/me  ", "https://charlie.example/me"],
    ];
    const comments: RinArchiveComment[] = websites.map(([name, guestWebsite], i) => ({
      id: 100 + i,
      feedId: 5,
      entrySlug: "existing",
      guestName: name,
      guestWebsite,
      content: `comment ${name}`,
      status: "pending",
      createdAt: `2025-04-01T00:00:${String(i).padStart(2, "0")}Z`,
    }));
    const zipBytes = await buildV1Zip({
      feeds: [{ id: 5, slug: "existing", title: "Existing" }],
      comments,
    });
    const stats = await runImport(target, zipBytes, {
      includeEntries: false,
      includeMoments: false,
      includeFriends: false,
      includeComments: true,
    });
    expect(stats.importedComments).toBe(websites.length);
    for (const [name, expected] of websites.map(([n, , w]) => [n, w] as const)) {
      const row = target.sqlite
        .prepare("SELECT guest_website FROM comments WHERE guest_name = ?")
        .get(name) as { guest_website: string };
      expect(row.guest_website).toBe(expected);
    }
  });

  test("rejects unsafe friend site/avatar URLs and strips unsafe rss URLs", async () => {
    const target = setupTestDb();
    const pngBytes = PNG_A;
    const friends: RinArchiveFriend[] = [
      { name: "Bad JS site", avatar: "https://safe.example/a.png", url: "javascript:alert(1)" },
      {
        name: "Bad data site",
        avatar: "https://safe.example/a.png",
        url: "data:text/html,<script>x</script>",
      },
      { name: "Bad vbs site", avatar: "https://safe.example/a.png", url: "vbscript:msgbox(1)" },
      { name: "Bad js avatar", avatar: "javascript:alert(1)", url: "https://f1.example" },
      {
        name: "Bad svg avatar",
        avatar: "data:image/svg+xml,<svg onload=alert(1)>",
        url: "https://f2.example",
      },
      {
        name: "Bad png data avatar",
        avatar: "data:image/png;base64,iVBORw0KGgo=",
        url: "https://f3.example",
      },
      { name: "Bad backslash blob", avatar: "/blob/uploads\\evil.png", url: "https://f4.example" },
      {
        name: "Safe JS RSS",
        avatar: "https://safe.example/a.png",
        url: "https://ok-rss1.example",
        rssUrl: "javascript:alert(1)",
      },
      {
        name: "Safe data RSS",
        avatar: "/blob/uploads/avatar.webp",
        url: "https://ok-rss2.example",
        rssUrl: "data:text/xml,<rss/>",
      },
      {
        name: "Fully safe",
        avatar: "./friends/0001.png",
        url: "https://ok.example/home",
        rssUrl: "https://ok.example/feed.xml",
      },
    ];
    const v1WithAvatar = await buildV1Zip({
      friends,
      images: [
        { path: "friends/0001.png", originalUrl: "./friends/0001.png", mimeType: "image/png" },
      ],
      imageFiles: new Map([["friends/0001.png", pngBytes]]),
    });

    const stats = await runImport(target, v1WithAvatar, {
      includeEntries: false,
      includeMoments: false,
      includeFriends: true,
      includeComments: false,
    });
    expect(stats.importedFriends).toBe(3);
    expect(stats.skipped).toBe(7);
    const rows = target.sqlite
      .prepare("SELECT name, site_url, avatar_url, rss_url FROM friends ORDER BY id")
      .all() as Array<{
      name: string;
      site_url: string;
      avatar_url: string;
      rss_url: string | null;
    }>;
    expect(rows.map((r) => r.name)).toEqual(["Safe JS RSS", "Safe data RSS", "Fully safe"]);
    expect(rows[0]!.rss_url).toBeNull();
    expect(rows[1]!.rss_url).toBeNull();
    expect(rows[2]).toMatchObject({
      site_url: "https://ok.example/home",
      rss_url: "https://ok.example/feed.xml",
    });
    expect(rows[2]!.avatar_url).toMatch(/^\/blob\/uploads\//);
  });

  test("supports both v1 and v2 imports, including v1 existing media URL skip optimization", async () => {
    const targetV1 = setupTestDb();
    insertMediaAsset(targetV1.sqlite, "existing/asset.png", "https://cdn.example.com/existing.png");
    const v1Zip = await buildV1Zip({
      feeds: [
        {
          id: 42,
          alias: "V1 Post",
          title: "V1 Post",
          content:
            "![old](https://cdn.example.com/existing.png) ![new](https://cdn.example.com/new.png)",
          status: "published",
          tags: ["v1-tag"],
        },
      ],
      images: [
        {
          path: "media/old.png",
          originalUrl: "https://cdn.example.com/existing.png",
          mimeType: "image/png",
        },
        {
          path: "media/new.png",
          originalUrl: "https://cdn.example.com/new.png",
          mimeType: "image/png",
        },
      ],
      imageFiles: new Map([
        ["media/old.png", PNG_C],
        ["media/new.png", PNG_B],
      ]),
    });
    const r2V1 = describeR2EnvForTarget(targetV1);
    const v1Stats = await runImport(targetV1, v1Zip, {
      env: r2V1.env,
      includeMoments: false,
      includeFriends: false,
      includeComments: false,
    });
    expect(v1Stats.importedEntries).toBe(1);
    expect(v1Stats.importedMedia).toBe(1);
    expect(r2V1.puts).toHaveLength(1);
    expect(countRows(targetV1.sqlite, "media_assets")).toBe(2);
    const v1Slug = targetV1.sqlite.prepare("SELECT slug FROM entries WHERE id = 1").get() as {
      slug: string;
    };
    expect(v1Slug.slug).toBe("v1-post");
    const v1Md = (
      targetV1.sqlite.prepare("SELECT content_md FROM entry_translations").get() as {
        content_md: string;
      }
    ).content_md;
    expect(v1Md).toContain("https://cdn.example.com/existing.png");
    expect(v1Md).not.toContain("https://cdn.example.com/new.png");

    const targetV2 = setupTestDb();
    const v2Zip = await buildNativeZip([
      {
        name: "manifest.json",
        bytes: new TextEncoder().encode(
          JSON.stringify({ version: "rin-export-v2", source: "next", exportedAt: NOW }),
        ),
        compress: true,
      },
      {
        name: "pages/v2-page/index.md",
        bytes: new TextEncoder().encode(
          "---\nslug: v2-page\ntitle: V2 Page\ntype: page\n---\n\nV2 body\n",
        ),
        compress: true,
      },
    ]);
    const v2Stats = await runImport(targetV2, v2Zip);
    expect(v2Stats.importedEntries).toBe(1);
    const pageRow = targetV2.sqlite
      .prepare("SELECT type, slug FROM entries WHERE slug = 'v2-page'")
      .get() as { type: string; slug: string };
    expect(pageRow.type).toBe("page");
  });

  test("links comments by feedId/entrySlug, remaps parentId and falls back missing authors", async () => {
    const target = setupTestDb();
    insertEntry(target.sqlite, { id: 40, slug: "pre-existing" });
    const comments: RinArchiveComment[] = [
      {
        id: 5002,
        parentId: 5001,
        feedId: 10,
        content: "child arrives first",
        authorUsername: "missing-author",
        guestName: "Fallback Guest",
        status: "approved",
      },
      {
        id: 5001,
        feedId: 10,
        entrySlug: "ignored-wrong-slug",
        content: "parent via feedId",
        authorUsername: "bob",
        guestName: "Ignored Guest",
        status: "approved",
      },
      {
        id: 5003,
        feedId: 9999,
        entrySlug: "pre-existing",
        content: "linked by slug fallback",
        status: "pending",
        guestName: "SlugGuest",
      },
      {
        id: 5004,
        feedId: 9999,
        entrySlug: "unknown-slug",
        content: "orphan skipped",
      },
      {
        id: 5005,
        feedId: 10,
        content: "default guest name",
        guestName: "",
        status: "rejected",
      },
      {
        id: 5006,
        parentId: 999999,
        feedId: 10,
        content: "missing parent becomes null",
      },
    ];
    const zipBytes = await buildV1Zip({
      feeds: [{ id: 10, slug: "brand-new", title: "Brand New", content: "Body" }],
      comments,
    });
    const stats = await runImport(target, zipBytes);
    expect(stats.importedEntries).toBe(1);
    expect(stats.importedComments).toBe(5);
    expect(stats.skipped).toBe(1);

    const newEntry = target.sqlite
      .prepare("SELECT id FROM entries WHERE slug = 'brand-new'")
      .get() as { id: number };
    const rows = target.sqlite
      .prepare("SELECT id, entry_id, user_id, parent_id, guest_name, content, status FROM comments")
      .all() as Array<{
      id: number;
      entry_id: number;
      user_id: number | null;
      parent_id: number | null;
      guest_name: string;
      content: string;
      status: string;
    }>;
    const byContent = (text: string) => rows.find((r) => r.content === text)!;
    const parent = byContent("parent via feedId");
    const child = byContent("child arrives first");
    expect(parent.entry_id).toBe(newEntry.id);
    expect(parent.user_id).toBe(2);
    expect(parent.guest_name).toBe("");
    expect(child.parent_id).toBe(parent.id);
    expect(child.user_id).toBeNull();
    expect(child.guest_name).toBe("Fallback Guest");
    expect(byContent("linked by slug fallback").entry_id).toBe(40);
    expect(byContent("default guest name").guest_name).toBe("Guest");
    expect(byContent("missing parent becomes null").parent_id).toBeNull();
  });

  test("calls onPublicChange only for public changes", async () => {
    const scenarios: Array<{
      name: string;
      expectedCalls: number;
      setup?: (target: ReturnType<typeof setupTestDb>) => void;
      archive: Partial<RinArchiveData>;
      includeEntries?: boolean;
    }> = [
      {
        name: "published entry",
        expectedCalls: 1,
        archive: { feeds: [{ id: 1, slug: "pub", title: "Pub", status: "published" }] },
      },
      {
        name: "new moment",
        expectedCalls: 1,
        archive: { moments: [{ content: "moment public" }] },
      },
      {
        name: "approved friend",
        expectedCalls: 1,
        archive: {
          friends: [
            {
              name: "AF",
              avatar: "https://af.example/a.png",
              url: "https://af.example",
              status: "approved",
            },
          ],
        },
      },
      {
        name: "approved comment on existing entry",
        expectedCalls: 1,
        setup: (t) => insertEntry(t.sqlite, { id: 7, slug: "existing-pub" }),
        archive: {
          feeds: [{ id: 7, slug: "existing-pub", title: "Existing Pub" }],
          comments: [
            { feedId: 7, entrySlug: "existing-pub", content: "approved c", status: "approved" },
          ],
        },
        includeEntries: false,
      },
      {
        name: "only draft entries",
        expectedCalls: 0,
        archive: { feeds: [{ id: 1, slug: "draft-only", title: "D", status: "draft" }] },
      },
      {
        name: "only pending and rejected friends",
        expectedCalls: 0,
        archive: {
          friends: [
            {
              name: "PF",
              avatar: "https://pf.example/a.png",
              url: "https://pf.example",
              status: "pending",
            },
            {
              name: "RF",
              avatar: "https://rf.example/a.png",
              url: "https://rf.example",
              status: "rejected",
            },
          ],
          comments: [],
        },
      },
      {
        name: "only pending/rejected comments on existing entry",
        expectedCalls: 0,
        setup: (t) => insertEntry(t.sqlite, { id: 8, slug: "pending-host" }),
        archive: {
          feeds: [{ id: 8, slug: "pending-host", title: "Pending Host" }],
          comments: [
            { feedId: 8, entrySlug: "pending-host", content: "p1", status: "pending" },
            { feedId: 8, entrySlug: "pending-host", content: "p2", status: "spam" },
          ],
        },
        includeEntries: false,
      },
      {
        name: "only skipped existing items and unknown-entry comments",
        expectedCalls: 0,
        setup: (t) => insertEntry(t.sqlite, { id: 9, slug: "already-here" }),
        archive: {
          feeds: [{ id: 9, slug: "already-here", title: "Existing", status: "published" }],
          comments: [{ feedId: 12345, entrySlug: "not-there", content: "no host" }],
        },
      },
      {
        name: "empty archive",
        expectedCalls: 0,
        archive: {},
      },
    ];

    for (const sc of scenarios) {
      const target = setupTestDb();
      sc.setup?.(target);
      let calls = 0;
      const zipBytes = await buildV1Zip(sc.archive);
      await runImport(target, zipBytes, {
        includeEntries: sc.includeEntries ?? true,
        onPublicChange: () => {
          calls += 1;
        },
      });
      expect(calls, sc.name).toBe(sc.expectedCalls);
    }
  });

  test("empty v2 archive returns zeroed stats without inserts or onPublicChange", async () => {
    const target = setupTestDb();
    const bytes = await buildV2ManifestZip();
    const instrumented = createInstrumentedD1(target.sqlite);
    let calls = 0;
    const stats = await runImport(target, bytes, {
      d1: instrumented.d1,
      onPublicChange: () => {
        calls += 1;
      },
    });
    expect(stats).toEqual({
      importedEntries: 0,
      importedMoments: 0,
      importedFriends: 0,
      importedComments: 0,
      importedMedia: 0,
      skipped: 0,
      errors: [],
    });
    expect(calls).toBe(0);
    for (const table of ["entries", "moments", "friends", "comments", "media_assets"]) {
      expect(countRows(target.sqlite, table)).toBe(0);
    }
  });

  test("manifest-less Markdown ZIP imports cleanly and invalid rawLocale falls back cleanly", async () => {
    const pngBytes = PNG_A;
    const zipBytes = await buildNativeZip([
      {
        name: "posts/no-manifest/index.md",
        bytes: new TextEncoder().encode("---\ntitle: Manifestless\n---\n\nHello ![x](./p.png)\n"),
        compress: true,
      },
      { name: "posts/no-manifest/p.png", bytes: pngBytes, compress: false },
      {
        name: "posts/no-manifest/index.xx-INVALID.md",
        bytes: new TextEncoder().encode(
          "---\nlocale: xx-INVALID\ntitle: Fallback Locale\n---\n\nFallback body\n",
        ),
        compress: true,
      },
    ]);
    const target = setupTestDb();
    target.sqlite
      .prepare("INSERT INTO site_settings (key, value_json) VALUES ('i18n.config', ?)")
      .run(JSON.stringify({ defaultLocale: "en", enabledLocales: ["en", "zh-CN"] }));
    const r2 = describeR2EnvForTarget(target);
    const stats = await runImport(target, zipBytes, {
      env: r2.env,
      rawLocale: "not-a-real-locale",
      includeMoments: false,
      includeFriends: false,
      includeComments: false,
    });
    expect(stats.importedEntries).toBe(1);
    expect(stats.importedMedia).toBe(1);
    const locales = (
      target.sqlite
        .prepare("SELECT locale FROM entry_translations ORDER BY sort_order")
        .all() as Array<{
        locale: string;
      }>
    ).map((r) => r.locale);
    expect(locales).toEqual(["zh-CN", "en"]);
    const fallbackRow = target.sqlite
      .prepare("SELECT locale FROM entry_translations WHERE title = 'Fallback Locale'")
      .get() as { locale: string };
    expect(fallbackRow.locale).toBe("en");
  });

  test("D1 budget stays bounded for a batch import without exact statement snapshots", async () => {
    const feedCount = 130;
    const feeds: RinArchiveFeed[] = Array.from({ length: feedCount }, (_, i) => ({
      id: 1000 + i,
      slug: `batch-post-${i}`,
      title: `Post ${i}`,
      status: i % 3 === 0 ? "draft" : "published",
      tags: [`tag-${i % 10}`],
      translations: [
        { locale: "en", title: `Post ${i} EN`, contentMd: `Body ${i}` },
        { locale: "zh-CN", title: `文章 ${i}`, contentMd: `正文 ${i}` },
      ],
    }));
    const comments: RinArchiveComment[] = Array.from({ length: 120 }, (_, i) => ({
      id: 5000 + i,
      feedId: 1000 + (i % feedCount),
      content: `Batch comment ${i}`,
      status: "pending",
    }));
    const zipBytes = await buildV1Zip({
      feeds,
      comments,
      moments: Array.from({ length: 30 }, (_, i) => ({ content: `Batch moment ${i}` })),
      friends: Array.from({ length: 30 }, (_, i) => ({
        name: `Friend ${i}`,
        avatar: `https://f${i}.example/a.png`,
        url: `https://f${i}.example`,
        status: i % 2 === 0 ? "approved" : "pending",
      })),
    });

    const target = setupTestDb();
    const instrumented = createInstrumentedD1(target.sqlite);
    let calls = 0;
    const stats = await runImport(target, zipBytes, {
      d1: instrumented.d1,
      onPublicChange: () => {
        calls += 1;
      },
    });

    expect(stats.importedEntries).toBe(feedCount);
    expect(stats.importedComments).toBe(120);
    expect(stats.importedMoments).toBe(30);
    expect(stats.importedFriends).toBe(30);
    expect(stats.errors).toEqual([]);
    expect(countRows(target.sqlite, "entries")).toBe(feedCount);
    expect(calls).toBe(1);
    expect(instrumented.batchSizes.length).toBeGreaterThan(0);
    expect(instrumented.executedSql.length).toBeLessThan(3500);
  });

  test("parseBoolField parses string booleans and applies fallback for unknown/undefined", () => {
    for (const fallback of [true, false]) {
      expect(parseBoolField("true", fallback)).toBe(true);
      expect(parseBoolField("1", fallback)).toBe(true);
      expect(parseBoolField("false", fallback)).toBe(false);
      expect(parseBoolField("0", fallback)).toBe(false);
      expect(parseBoolField("unknown", fallback)).toBe(fallback);
      expect(parseBoolField("TRUE", fallback)).toBe(fallback);
      expect(parseBoolField(undefined, fallback)).toBe(fallback);
      expect(parseBoolField(null, fallback)).toBe(fallback);
    }
    expect(parseBoolField(undefined)).toBe(true);
  });

  test("normalizeSiteUrl trims, strips trailing slashes and lowercases", () => {
    expect(normalizeSiteUrl("  HTTPS://Example.COM/Path///  ")).toBe("https://example.com/path");
    expect(normalizeSiteUrl("https://example.com/")).toBe("https://example.com");
    expect(normalizeSiteUrl("example.com")).toBe("example.com");
    expect(normalizeSiteUrl("")).toBe("");
  });

  test("normalizeTs handles ISO timestamps, date-only strings, invalid strings and empty values", () => {
    expect(normalizeTs("2024-05-06T07:08:09.123Z")).toBe("2024-05-06T07:08:09");
    expect(normalizeTs("2024-05-06")).toBe("2024-05-06T00:00:00");
    expect(normalizeTs("not a date")).toBe("not a date");
    expect(normalizeTs("  invalid value  ")).toBe("invalid value");
    expect(normalizeTs("")).toBe("");
    expect(normalizeTs(null)).toBe("");
    expect(normalizeTs(undefined)).toBe("");
  });

  test("parsePositiveFeedId accepts positive safe integers and rejects non-canonical ids", () => {
    expect(parsePositiveFeedId(42)).toBe(42);
    expect(parsePositiveFeedId("42")).toBe(42);
    expect(parsePositiveFeedId(" 7 ")).toBe(7);
    for (const bad of [
      0,
      "0",
      -5,
      "-5",
      2.5,
      1.5,
      "01",
      "007",
      "abc",
      "",
      Number.MAX_SAFE_INTEGER + 1,
      String(Number.MAX_SAFE_INTEGER + 1),
      null,
      undefined,
    ]) {
      expect(parsePositiveFeedId(bad)).toBeNull();
    }
  });

  test("resolveArchiveFeedSlug prioritizes alias, then slug, then numeric id fallback", () => {
    expect(resolveArchiveFeedSlug({ id: 5, alias: " My Alias! ", slug: "explicit-slug" })).toEqual({
      slug: "my-alias",
      feedId: 5,
    });
    expect(resolveArchiveFeedSlug({ id: 5, alias: "!!!", slug: " Hello, World! " })).toEqual({
      slug: "hello-world",
      feedId: 5,
    });
    expect(resolveArchiveFeedSlug({ id: 5, alias: "", slug: "Custom Slug" })).toEqual({
      slug: "custom-slug",
      feedId: 5,
    });
    expect(resolveArchiveFeedSlug({ id: "12" as unknown as number, slug: "" })).toEqual({
      slug: "12",
      feedId: 12,
    });
    expect(resolveArchiveFeedSlug({ id: "42" as unknown as number, alias: "---" })).toEqual({
      slug: "42",
      feedId: 42,
    });
    expect(resolveArchiveFeedSlug({ id: 0, slug: "   " })).toEqual({ slug: null, feedId: null });
    expect(resolveArchiveFeedSlug({ id: undefined as unknown as number })).toEqual({
      slug: null,
      feedId: null,
    });
  });

  test("importRinArchive wraps non-AppError read failures as importer.invalidZip AppError", async () => {
    const target = setupTestDb();
    const bytes = await buildV2ManifestZip();
    const file = zipFile(bytes);
    const spy = spyOn(file, "arrayBuffer").mockRejectedValue(new Error("disk read failed"));
    cleanups.push(() => spy.mockRestore());
    await expectArchiveAppError(
      importRinArchive({
        db: target.d1,
        d1: target.d1,
        env: createMockR2Env(target.d1).env,
        userId: 1,
        file,
        includeEntries: true,
        includeMoments: true,
        includeFriends: true,
        includeComments: true,
      }),
      "importer.invalidZip",
    );
  });
});

describe("Track 2 — Characterization edge cases", () => {
  test("[provisional] parseBoolField passes boolean inputs through the fallback branch", () => {
    expect(parseBoolField(true, false)).toBe(false);
    expect(parseBoolField(false, true)).toBe(true);
    expect(parseBoolField(true, true)).toBe(true);
    expect(parseBoolField(false, false)).toBe(false);
  });

  test("[provisional] raw corrupt bytes and zero-byte files surface parser AppError codes", async () => {
    const target = setupTestDb();
    for (const bytes of [new Uint8Array(0), new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3])]) {
      await expectArchiveAppError(runImport(target, bytes), "importer.invalidArchive");
    }
  });

  test("[provisional] structurally empty ZIP without manifest rejects with invalidManifest", async () => {
    const target = setupTestDb();
    const emptyZip = await buildNativeZip([]);
    await expectArchiveAppError(runImport(target, emptyZip), "importer.invalidManifest");
  });

  test("[provisional] unresolvable parentId cycles are handled without hanging", async () => {
    const target = setupTestDb();
    insertEntry(target.sqlite, { id: 3, slug: "cycle-host" });
    const zipBytes = await buildV1Zip({
      feeds: [{ id: 3, slug: "cycle-host", title: "Cycle Host" }],
      comments: [
        { id: 701, parentId: 702, feedId: 3, entrySlug: "cycle-host", content: "node a" },
        { id: 702, parentId: 701, feedId: 3, entrySlug: "cycle-host", content: "node b" },
      ],
    });
    const stats = await runImport(target, zipBytes, {
      includeEntries: false,
      includeMoments: false,
      includeFriends: false,
      includeComments: true,
    });
    expect(stats.importedComments).toBe(2);
    expect(countRows(target.sqlite, "comments")).toBe(2);
  });
});
