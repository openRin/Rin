import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { MediaReferenceDTO, MediaReferenceKind, MediaVariantDTO } from "@openrin/contracts";
import type { RinEnv } from "@openrin/server";
import { encodeStorageKey } from "@openrin/server/storage";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { registerCommentsMediaHooks } from "../../../comments/src/server/media-hooks.ts";
import { registerEntriesMediaHooks } from "../../../entries/src/server/media-hooks.ts";
import { registerFriendsMediaHooks } from "../../../friends/src/server/media-hooks.ts";
import { registerMomentsMediaHooks } from "../../../moments/src/server/media-hooks.ts";
import { setMediaEventEmitter } from "../lib/media-hooks.ts";
import {
  listMediaWithReferenceCounts,
  listMediaWithReferenceCountsAndS3,
} from "../lib/media-listing.ts";

const NOW_ISO = "2026-12-20T12:00:00.000Z";
const BASE_MIGRATIONS = [
  "../../../../migrations/0000_init.sql",
  "../../../../migrations/0001_moment_translations.sql",
  "../../../../migrations/0002_entry_translation_order.sql",
  "../../../../migrations/0005_media_variants.sql",
  "../../../../migrations/0008_perf_indexes.sql",
];
const JOBS_MIGRATION = "../../../../node_modules/@openrin/db/migrations/0003_background_jobs.sql";

const openSqlite: Database[] = [];

beforeEach(() => {
  setMediaEventEmitter({
    async serial(name: string, payload: unknown) {
      if (name !== "media:collect-live-refs") return;
      registerFriendsMediaHooks(payload as never);
      registerMomentsMediaHooks(payload as never);
      registerCommentsMediaHooks(payload as never);
      registerEntriesMediaHooks(payload as never);
    },
  } as never);
});

afterEach(() => {
  setMediaEventEmitter(null);
  while (openSqlite.length > 0) openSqlite.pop()!.close();
});

function setSetting(sqlite: Database, key: string, valueJson: string) {
  sqlite
    .prepare(
      "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?)",
    )
    .run(key, valueJson, NOW_ISO);
}

function getSetting(sqlite: Database, key: string): string | null {
  const row = sqlite.prepare("SELECT value_json FROM site_settings WHERE key = ?").get(key) as
    | { value_json?: string }
    | undefined;
  return row?.value_json ?? null;
}

function setupDb(opts: { blurhash?: boolean; jobsTable?: boolean; refsIndexed?: string } = {}) {
  const sqlite = new Database(":memory:");
  openSqlite.push(sqlite);
  for (const file of BASE_MIGRATIONS) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, file), "utf8"));
  }
  if (opts.blurhash !== false) {
    sqlite.exec("ALTER TABLE media_assets ADD COLUMN blurhash TEXT DEFAULT '' NOT NULL");
  }
  if (opts.jobsTable !== false) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, JOBS_MIGRATION), "utf8"));
  }
  if (opts.refsIndexed !== undefined) {
    setSetting(sqlite, "media.refs_indexed", opts.refsIndexed);
  }
  return { sqlite, baseD1: createSqliteD1Mock(sqlite) };
}

interface InstrumentHooks {
  onBatch?: (info: { batchCall: number; sqls: string[] }) => void;
}

function refsOf(item: { references?: MediaReferenceDTO[] }): MediaReferenceDTO[] {
  expect(item.references).toBeDefined();
  return item.references!;
}

function variantsOf(item: { variants?: MediaVariantDTO[] }): MediaVariantDTO[] {
  expect(item.variants).toBeDefined();
  return item.variants!;
}

function instrumentD1(baseD1: D1Database, hooks: InstrumentHooks = {}) {
  let batchCalls = 0;
  const wrapStmt = (inner: D1PreparedStatement, sql: string): D1PreparedStatement => {
    const stmt: Record<string, unknown> = {
      __sql: sql,
      bind(...values: unknown[]) {
        return wrapStmt(inner.bind(...values), sql);
      },
      all: inner.all.bind(inner),
      first: inner.first.bind(inner),
      run: inner.run.bind(inner),
      raw: inner.raw.bind(inner),
    };
    return stmt as unknown as D1PreparedStatement;
  };
  const d1 = {
    ...baseD1,
    prepare(sql: string) {
      return wrapStmt(baseD1.prepare(sql), sql);
    },
    async batch(stmts: D1PreparedStatement[]) {
      batchCalls += 1;
      const sqls = stmts.map((s) => (s as unknown as { __sql?: string }).__sql ?? "");
      hooks.onBatch?.({ batchCall: batchCalls, sqls });
      return baseD1.batch(stmts);
    },
  } as unknown as D1Database;
  return { d1, getBatchCalls: () => batchCalls };
}

function insertAsset(
  sqlite: Database,
  input: {
    id?: number;
    key: string;
    url: string;
    uploaderId?: number | null;
    width?: number | null;
    height?: number | null;
    blurhash?: string;
  },
): number {
  const id =
    input.id ??
    (
      sqlite.prepare("SELECT COALESCE(MAX(id), 0) + 1 AS next FROM media_assets").get() as {
        next: number;
      }
    ).next;
  const cols = [
    "id",
    "key",
    "url",
    "mime_type",
    "size_bytes",
    "storage_backend",
    "uploader_id",
    "created_at",
  ];
  const vals: unknown[] = [
    id,
    input.key,
    input.url,
    "image/webp",
    2048,
    "r2",
    input.uploaderId === undefined ? 1 : input.uploaderId,
    NOW_ISO,
  ];
  if (input.width !== undefined) {
    cols.push("width");
    vals.push(input.width);
  }
  if (input.height !== undefined) {
    cols.push("height");
    vals.push(input.height);
  }
  if (input.blurhash !== undefined) {
    cols.push("blurhash");
    vals.push(input.blurhash);
  }
  sqlite
    .prepare(
      `INSERT INTO media_assets (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`,
    )
    .run(...(vals as []));
  return id;
}

function makeAsset(i: number) {
  return {
    key: `uploads/photo-${i}.webp`,
    url: `https://cdn.example.com/uploads/photo-${i}.webp`,
  };
}

function insertRef(
  sqlite: Database,
  mediaKey: string,
  kind: MediaReferenceKind,
  refId: number,
  label: string,
) {
  sqlite
    .prepare(
      "INSERT INTO media_references (media_key, ref_kind, ref_id, ref_label) VALUES (?, ?, ?, ?)",
    )
    .run(mediaKey, kind, refId, label);
}

function insertVariant(sqlite: Database, assetId: number, width: number, preset: string) {
  sqlite
    .prepare(
      "INSERT INTO media_variants (asset_id, preset, width, height, key, url, mime_type, size_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, 'image/webp', 100, ?)",
    )
    .run(
      assetId,
      preset,
      width,
      Math.round(width * 0.75),
      `variants/${assetId}-${preset}.webp`,
      `https://cdn.example.com/variants/${assetId}-${preset}.webp`,
      NOW_ISO,
    );
}

function insertUser(sqlite: Database, id: number, name: string, avatarUrl = "") {
  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, avatar_url, role) VALUES (?, ?, ?, ?, 'member')",
    )
    .run(id, name.toLowerCase(), name, avatarUrl);
}

function insertFriend(sqlite: Database, id: number, name: string, avatarUrl: string) {
  sqlite
    .prepare(
      "INSERT INTO friends (id, name, avatar_url, site_url, status) VALUES (?, ?, ?, ?, 'approved')",
    )
    .run(id, name, avatarUrl, `https://friend-${id}.example`);
}

function makeQueueEnv(sent: Array<Record<string, unknown>>) {
  return {
    TASK_QUEUE: {
      async send(msg: unknown) {
        sent.push(msg as Record<string, unknown>);
      },
    },
  } as unknown as RinEnv;
}

describe("Spec & Invariants", () => {
  test("empty media_assets returns empty items, zero total, and s3Cfg from valid or invalid storage.s3 JSON", async () => {
    const { sqlite, baseD1 } = setupDb();
    const empty = await listMediaWithReferenceCountsAndS3(baseD1);
    expect(empty).toEqual({ items: [], total: 0, s3Cfg: null });
    expect(await listMediaWithReferenceCounts(baseD1)).toEqual([]);

    const s3 = {
      s3Endpoint: "https://s3.example.com",
      s3Bucket: "media-bucket",
      s3Region: "auto",
      s3AccessHost: "https://cdn.example.com",
      s3AccessKeyId: "AKIA",
      s3ForcePathStyle: true,
      s3SecretAccessKey: "secret",
    };
    setSetting(sqlite, "storage.s3", JSON.stringify(s3));
    const withS3 = await listMediaWithReferenceCountsAndS3(baseD1);
    expect(withS3).toEqual({ items: [], total: 0, s3Cfg: s3 });

    setSetting(sqlite, "storage.s3", "{not-valid-json");
    const invalid = await listMediaWithReferenceCountsAndS3(baseD1);
    expect(invalid.items).toEqual([]);
    expect(invalid.total).toBe(0);
    expect(invalid.s3Cfg).toBeNull();
  });

  test("listMediaWithReferenceCounts returns the exact same items as ...AndS3(db, opts).items", async () => {
    const { sqlite, baseD1 } = setupDb({ refsIndexed: "true" });
    for (let i = 1; i <= 6; i++) {
      const a = makeAsset(i);
      const id = insertAsset(sqlite, { ...a, uploaderId: i % 2 });
      insertRef(sqlite, a.url, "entry", i, `Post ${i}`);
      insertVariant(sqlite, id, 480, "sm");
    }
    for (const opts of [{}, { limit: 2, offset: 1 }, { uploaderId: 1, limit: 3 }]) {
      const plain = await listMediaWithReferenceCounts(baseD1, opts);
      const full = await listMediaWithReferenceCountsAndS3(baseD1, opts);
      expect(plain).toEqual(full.items);
      expect(plain.length).toBeGreaterThan(0);
    }
  });

  test("orders by id DESC, supports limit/offset, clamps negative offset to 0, and keeps total independent", async () => {
    const { sqlite, baseD1 } = setupDb({ refsIndexed: "true" });
    for (const id of [5, 1, 9, 3, 12, 7, 2, 10, 4, 11, 6, 8]) {
      insertAsset(sqlite, { id, ...makeAsset(id) });
    }

    const all = await listMediaWithReferenceCountsAndS3(baseD1);
    expect(all.items.map((i) => i.id)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
    expect(all.total).toBe(12);

    const page = await listMediaWithReferenceCountsAndS3(baseD1, { limit: 4, offset: 3 });
    expect(page.items.map((i) => i.id)).toEqual([9, 8, 7, 6]);
    expect(page.total).toBe(12);

    const negOffset = await listMediaWithReferenceCountsAndS3(baseD1, { limit: 3, offset: -25 });
    expect(negOffset.items.map((i) => i.id)).toEqual([12, 11, 10]);
    expect(negOffset.total).toBe(12);

    const pastEnd = await listMediaWithReferenceCountsAndS3(baseD1, { limit: 5, offset: 100 });
    expect(pastEnd.items).toEqual([]);
    expect(pastEnd.total).toBe(12);
  });

  test("uploaderId filtering (specific id and uploaderId=0) narrows both items and total", async () => {
    const { sqlite, baseD1 } = setupDb({ refsIndexed: "true" });
    insertAsset(sqlite, { ...makeAsset(1), uploaderId: 1 });
    insertAsset(sqlite, { ...makeAsset(2), uploaderId: 2 });
    insertAsset(sqlite, { ...makeAsset(3), uploaderId: 2 });
    insertAsset(sqlite, { ...makeAsset(4), uploaderId: null });
    insertAsset(sqlite, { ...makeAsset(5), uploaderId: 0 });
    insertAsset(sqlite, { ...makeAsset(6), uploaderId: 0 });

    const u2 = await listMediaWithReferenceCountsAndS3(baseD1, { uploaderId: 2 });
    expect(u2.items.map((i) => i.uploaderId)).toEqual([2, 2]);
    expect(u2.total).toBe(2);

    const u0 = await listMediaWithReferenceCountsAndS3(baseD1, { uploaderId: 0 });
    expect(u0.items.map((i) => i.id)).toEqual([6, 5]);
    expect(u0.items.every((i) => i.uploaderId === 0)).toBe(true);
    expect(u0.total).toBe(2);

    const u2Limited = await listMediaWithReferenceCountsAndS3(baseD1, {
      uploaderId: 2,
      limit: 1,
      offset: 1,
    });
    expect(u2Limited.items.map((i) => i.id)).toEqual([2]);
    expect(u2Limited.total).toBe(2);

    const unmatched = await listMediaWithReferenceCountsAndS3(baseD1, { uploaderId: 999 });
    expect(unmatched.items).toEqual([]);
    expect(unmatched.total).toBe(0);

    const all = await listMediaWithReferenceCountsAndS3(baseD1);
    expect(all.total).toBe(6);
  });

  test("matches references by key, url, and /blob/<encoded key>, dedupes refs, and omits id when <= 0", async () => {
    const { sqlite, baseD1 } = setupDb({ refsIndexed: "true" });
    insertUser(sqlite, 1, "Owner");
    const specialKey = "uploads/图片 文件夹/photo (1) #2.webp";
    const specialUrl = "https://cdn.example.com/custom-url.webp";
    const a1 = insertAsset(sqlite, {
      key: "uploads/by-key.webp",
      url: "https://cdn.example.com/by-key.webp",
    });
    const a2 = insertAsset(sqlite, { key: "uploads/by-url.webp", url: specialUrl });
    const a3 = insertAsset(sqlite, {
      key: specialKey,
      url: "https://cdn.example.com/by-blob.webp",
    });

    // Same logical ref stored under key, url, and /blob/<key> must dedupe per asset
    const encodedBlob = `/blob/${encodeStorageKey(specialKey)}`;
    for (const lookup of [
      `uploads/by-key.webp`,
      "https://cdn.example.com/by-key.webp",
      `/blob/${encodeStorageKey("uploads/by-key.webp")}`,
    ]) {
      insertRef(sqlite, lookup, "entry", 7, "Dedup Post");
    }
    insertRef(sqlite, specialUrl, "moment", 3, "URL Moment");
    insertRef(sqlite, encodedBlob, "comment", 0, "Zero id comment");
    insertRef(sqlite, encodedBlob, "comment", -5, "Negative id comment");
    setSetting(sqlite, "site.avatar", JSON.stringify(encodedBlob));

    const res = await listMediaWithReferenceCountsAndS3(baseD1);
    const byId = new Map(res.items.map((i) => [i.id, i]));

    expect(refsOf(byId.get(a1)!)).toEqual([{ kind: "entry", id: 7, label: "Dedup Post" }]);
    expect(byId.get(a1)!.referenceCount).toBe(1);

    const mRefs = refsOf(byId.get(a2)!).filter((r) => r.kind === "moment");
    expect(mRefs).toEqual([{ kind: "moment", id: 3, label: "URL Moment" }]);

    const a3Refs = refsOf(byId.get(a3)!);
    expect(a3Refs).toHaveLength(3);
    expect(byId.get(a3)!.referenceCount).toBe(a3Refs.length);
    const commentRef = a3Refs.find((r) => r.label === "Zero id comment")!;
    expect(commentRef).toEqual({ kind: "comment", label: "Zero id comment" });
    expect("id" in commentRef).toBe(false);
    const negRef = a3Refs.find((r) => r.label === "Negative id comment")!;
    expect(negRef).toEqual({ kind: "comment", label: "Negative id comment" });
    expect("id" in negRef).toBe(false);
    const avatarRef = a3Refs.find((r) => r.kind === "site_avatar")!;
    expect(avatarRef).toEqual({ kind: "site_avatar", label: "site.avatar" });
    expect("id" in avatarRef).toBe(false);
  });

  test("derives entry, branding, friend, and multi-kind categories while comment/setting yield []", async () => {
    const { sqlite, baseD1 } = setupDb({ refsIndexed: "true" });
    const mk = (n: number) => {
      const p = makeAsset(n);
      return insertAsset(sqlite, p);
    };
    const entryId = mk(1);
    const momentId = mk(2);
    const avatarId = mk(3);
    const faviconId = mk(4);
    const footerId = mk(5);
    const userAvId = mk(6);
    const friendId = mk(7);
    const noticeId = mk(8);
    const commentId = mk(9);
    const settingId = mk(10);
    const multiId = mk(11);

    const urlOf = (id: number) => {
      const row = sqlite.prepare("SELECT url FROM media_assets WHERE id = ?").get(id) as {
        url: string;
      };
      return row.url;
    };

    insertRef(sqlite, urlOf(entryId), "entry", 1, "Entry");
    insertRef(sqlite, urlOf(momentId), "moment", 2, "Moment");
    setSetting(sqlite, "site.avatar", JSON.stringify(urlOf(avatarId)));
    setSetting(sqlite, "site.favicon", JSON.stringify(urlOf(faviconId)));
    setSetting(sqlite, "site.footer", JSON.stringify(urlOf(footerId)));

    insertUser(sqlite, 50, "Alice", urlOf(userAvId));
    insertFriend(sqlite, 60, "Buddy", urlOf(friendId));
    setSetting(sqlite, "friends.notice", JSON.stringify(urlOf(noticeId)));
    insertRef(sqlite, urlOf(commentId), "comment", 15, "Nice image");
    setSetting(sqlite, "custom.sidebar", JSON.stringify(urlOf(settingId)));

    insertRef(sqlite, urlOf(multiId), "entry", 20, "Cover");
    setSetting(sqlite, "site.avatar_variants", JSON.stringify(urlOf(multiId)));
    insertFriend(sqlite, 61, "MultiFriend", urlOf(multiId));

    const { items } = await listMediaWithReferenceCountsAndS3(baseD1);
    const cats = (id: number) => items.find((i) => i.id === id)!.categories;
    expect(cats(entryId)).toEqual(["entry"]);
    expect(cats(momentId)).toEqual(["entry"]);
    expect(cats(avatarId)).toEqual(["branding"]);
    expect(cats(faviconId)).toEqual(["branding"]);
    expect(cats(footerId)).toEqual(["branding"]);
    expect(cats(userAvId)).toEqual(["branding"]);
    expect(cats(friendId)).toEqual(["friend"]);
    expect(cats(noticeId)).toEqual(["friend"]);
    expect(cats(commentId)).toEqual([]);
    expect(cats(settingId)).toEqual([]);
    expect(cats(multiId)).toEqual(expect.arrayContaining(["entry", "branding", "friend"]));
    expect(cats(multiId)).toHaveLength(3);
  });

  test("attaches variants to matching asset_id sorted by width ascending and chunks >80 rows cleanly", async () => {
    const { sqlite, baseD1 } = setupDb({ refsIndexed: "true" });
    for (let i = 1; i <= 95; i++) {
      const id = insertAsset(sqlite, { ...makeAsset(i) });
      // Insert wider variant first so sorting is exercised
      insertVariant(sqlite, id, 960, "lg");
      insertVariant(sqlite, id, 320, "sm");
      insertRef(sqlite, `uploads/photo-${i}.webp`, "entry", 100 + i, `Asset ${i}`);
    }

    const res = await listMediaWithReferenceCountsAndS3(baseD1, { limit: 100 });
    expect(res.items.length).toBe(95);
    for (const item of res.items) {
      const vs = variantsOf(item);
      expect(vs.map((v) => v.width)).toEqual([320, 960]);
      expect(vs.every((v) => v.assetId === item.id)).toBe(true);
      expect(item.references).toEqual([
        { kind: "entry", id: 100 + item.id, label: `Asset ${item.id}` },
      ]);
    }

    const limited = await listMediaWithReferenceCountsAndS3(baseD1, { limit: 5, offset: 10 });
    expect(limited.items.map((i) => i.id)).toEqual([85, 84, 83, 82, 81]);
    for (const item of limited.items) {
      const vs = variantsOf(item);
      expect(vs.every((v) => v.assetId === item.id)).toBe(true);
      expect(vs).toHaveLength(2);
    }
  });

  for (const flag of ["true", "1"]) {
    test(`refs_indexed='${flag}' ignores stale branding/user_avatar snapshots, keeps indexed kinds and live refs`, async () => {
      const { sqlite, baseD1 } = setupDb({ refsIndexed: flag });
      insertUser(sqlite, 1, "Admin");
      const oldAvatar = insertAsset(sqlite, makeAsset(1));
      const oldUserAv = insertAsset(sqlite, makeAsset(2));
      const liveAvatar = insertAsset(sqlite, makeAsset(3));
      const liveUserAv = insertAsset(sqlite, makeAsset(4));
      const entryA = insertAsset(sqlite, makeAsset(5));
      const momentA = insertAsset(sqlite, makeAsset(6));
      const commentA = insertAsset(sqlite, makeAsset(7));

      const url = (id: number) =>
        (sqlite.prepare("SELECT url FROM media_assets WHERE id = ?").get(id) as { url: string })
          .url;

      insertRef(sqlite, url(oldAvatar), "site_avatar", 0, "site.avatar");
      insertRef(sqlite, url(oldAvatar), "site_footer", 0, "site.footer");
      insertRef(sqlite, url(oldUserAv), "user_avatar", 1, "Admin");
      insertRef(sqlite, url(entryA), "entry", 11, "Indexed Entry");
      insertRef(sqlite, url(momentA), "moment", 12, "Indexed Moment");
      insertRef(sqlite, url(commentA), "comment", 13, "Indexed Comment");

      setSetting(sqlite, "site.avatar", JSON.stringify(url(liveAvatar)));
      sqlite.prepare("UPDATE users SET avatar_url = ? WHERE id = 1").run(url(liveUserAv));

      const { items } = await listMediaWithReferenceCountsAndS3(baseD1);
      const byId = new Map(items.map((i) => [i.id, i]));
      expect(byId.get(oldAvatar)!.references).toEqual([]);
      expect(byId.get(oldAvatar)!.referenceCount).toBe(0);
      expect(byId.get(oldUserAv)!.references).toEqual([]);
      expect(byId.get(liveAvatar)!.references).toEqual([
        { kind: "site_avatar", label: "site.avatar" },
      ]);
      expect(byId.get(liveUserAv)!.references).toEqual([
        { kind: "user_avatar", id: 1, label: "Admin" },
      ]);
      expect(byId.get(entryA)!.references).toEqual([
        { kind: "entry", id: 11, label: "Indexed Entry" },
      ]);
      expect(byId.get(momentA)!.references).toEqual([
        { kind: "moment", id: 12, label: "Indexed Moment" },
      ]);
      expect(byId.get(commentA)!.references).toEqual([
        { kind: "comment", id: 13, label: "Indexed Comment" },
      ]);
    });
  }

  test("missing blurhash column falls back to blurhash: null while still loading variants and refs", async () => {
    const { sqlite, baseD1 } = setupDb({ blurhash: false, refsIndexed: "true" });
    const a = makeAsset(1);
    const id = insertAsset(sqlite, { ...a, width: 800, height: 600 });
    insertVariant(sqlite, id, 400, "sm");
    insertRef(sqlite, a.key, "entry", 4, "Blurhash Fallback Post");

    const res = await listMediaWithReferenceCountsAndS3(baseD1);
    expect(res.items).toHaveLength(1);
    expect(res.items[0]!.blurhash).toBeNull();
    expect(res.items[0]!.width).toBe(800);
    expect(res.items[0]!.height).toBe(600);
    expect(variantsOf(res.items[0]!).map((v) => v.width)).toEqual([400]);
    expect(res.items[0]!.references).toEqual([
      { kind: "entry", id: 4, label: "Blurhash Fallback Post" },
    ]);

    const withHash = setupDb({ blurhash: true, refsIndexed: "true" });
    insertAsset(withHash.sqlite, {
      ...makeAsset(2),
      width: 100,
      height: 100,
      blurhash: "LEHV6nWB2yk8pyo0adR*.7kCMdnj",
    });
    const roundTrip = await listMediaWithReferenceCountsAndS3(withHash.baseD1);
    expect(roundTrip.items[0]!.blurhash).toBe("LEHV6nWB2yk8pyo0adR*.7kCMdnj");
  });

  test("missing width/height columns falls back to null dimensions and keeps references", async () => {
    const { sqlite, baseD1 } = setupDb({ refsIndexed: "true" });
    const a = makeAsset(1);
    const id = insertAsset(sqlite, { ...a });
    sqlite.exec("ALTER TABLE media_assets DROP COLUMN width");
    sqlite.exec("ALTER TABLE media_assets DROP COLUMN height");
    insertVariant(sqlite, id, 400, "sm");
    insertRef(sqlite, a.url, "entry", 9, "No Dimensions");

    const res = await listMediaWithReferenceCountsAndS3(baseD1);
    expect(res.items).toHaveLength(1);
    expect(res.items[0]!.width).toBeNull();
    expect(res.items[0]!.height).toBeNull();
    expect(res.items[0]!.blurhash).toBeNull();
    expect(res.items[0]!.references).toEqual([{ kind: "entry", id: 9, label: "No Dimensions" }]);
  });

  test("missing media_variants table on indexed path returns variants: [] and still returns references", async () => {
    const { sqlite, baseD1 } = setupDb({ refsIndexed: "true" });
    const a = makeAsset(1);
    insertAsset(sqlite, { ...a });
    sqlite.exec("DROP TABLE media_variants");
    insertRef(sqlite, a.key, "entry", 5, "Still Referenced");

    const res = await listMediaWithReferenceCountsAndS3(baseD1);
    expect(res.items).toHaveLength(1);
    expect(res.items[0]!.variants).toEqual([]);
    expect(res.items[0]!.references).toEqual([{ kind: "entry", id: 5, label: "Still Referenced" }]);
  });

  test("rethrows unexpected D1 errors from main batch, variants query, and refs batch", async () => {
    const main = setupDb({ refsIndexed: "true" });
    insertAsset(main.sqlite, makeAsset(1));
    const mainWrapped = instrumentD1(main.baseD1, {
      onBatch({ batchCall }) {
        if (batchCall === 1) throw new Error("D1_ERROR: disk I/O error");
      },
    });
    await expect(listMediaWithReferenceCountsAndS3(mainWrapped.d1)).rejects.toThrow(
      /disk I\/O error/,
    );

    const variants = setupDb({ refsIndexed: "true" });
    const vAsset = makeAsset(2);
    const vId = insertAsset(variants.sqlite, vAsset);
    insertVariant(variants.sqlite, vId, 400, "sm");
    const variantsWrapped = instrumentD1(variants.baseD1, {
      onBatch({ sqls }) {
        if (sqls.some((s) => s.includes("FROM media_variants"))) {
          throw new Error("D1_ERROR: SQLITE_BUSY");
        }
      },
    });
    await expect(listMediaWithReferenceCountsAndS3(variantsWrapped.d1)).rejects.toThrow(
      /SQLITE_BUSY/,
    );

    const refs = setupDb({ refsIndexed: "true" });
    insertAsset(refs.sqlite, makeAsset(3));
    const refsWrapped = instrumentD1(refs.baseD1, {
      onBatch({ sqls }) {
        if (sqls.some((s) => s.includes("FROM media_references"))) {
          throw new Error("D1_ERROR: disk I/O error on refs");
        }
      },
    });
    await expect(listMediaWithReferenceCountsAndS3(refsWrapped.d1)).rejects.toThrow(
      /disk I\/O error on refs/,
    );
  });

  test("handles zero matching references/variants and empty pages without crashing", async () => {
    const { sqlite, baseD1 } = setupDb({ refsIndexed: "true" });
    for (let i = 1; i <= 3; i++) insertAsset(sqlite, makeAsset(i));
    // An entry ref pointing to an unrelated key must not attach to these assets
    insertRef(sqlite, "uploads/unrelated-other.webp", "entry", 1, "Unrelated");

    const res = await listMediaWithReferenceCountsAndS3(baseD1);
    expect(res.items).toHaveLength(3);
    for (const item of res.items) {
      expect(item.referenceCount).toBe(0);
      expect(item.references).toEqual([]);
      expect(item.variants).toEqual([]);
      expect(item.categories).toEqual([]);
    }

    const emptyPage = await listMediaWithReferenceCountsAndS3(baseD1, { limit: 10, offset: 999 });
    expect(emptyPage.items).toEqual([]);
    expect(emptyPage.total).toBe(3);
  });
});

describe("[provisional] Characterization", () => {
  test("[provisional] indexed page of 25 assets completes in <= 3 rawDb.batch calls", async () => {
    const { sqlite, baseD1 } = setupDb({ refsIndexed: "true" });
    for (let i = 1; i <= 25; i++) {
      const a = makeAsset(i);
      const id = insertAsset(sqlite, { ...a });
      insertVariant(sqlite, id, 320, "sm");
      insertVariant(sqlite, id, 640, "lg");
      insertRef(sqlite, a.key, "entry", i, `Post ${i}`);
    }

    const wrapped = instrumentD1(baseD1);
    const res = await listMediaWithReferenceCountsAndS3(wrapped.d1, { limit: 25 });
    expect(res.items).toHaveLength(25);
    expect(res.total).toBe(25);
    expect(res.items.every((i) => i.referenceCount === 1 && variantsOf(i).length === 2)).toBe(true);
    expect(wrapped.getBatchCalls()).toBeLessThanOrEqual(3);
  });

  test("[provisional] missing width/height columns skips loading variants", async () => {
    const { sqlite, baseD1 } = setupDb({ refsIndexed: "true" });
    const a = makeAsset(1);
    const id = insertAsset(sqlite, { ...a });
    sqlite.exec("ALTER TABLE media_assets DROP COLUMN width");
    sqlite.exec("ALTER TABLE media_assets DROP COLUMN height");
    insertVariant(sqlite, id, 400, "sm");
    const res = await listMediaWithReferenceCountsAndS3(baseD1);
    expect(variantsOf(res.items[0]!)).toEqual([]);
  });

  test("[provisional] unindexed large DB without background_jobs table still enqueues backfill", async () => {
    const { sqlite, baseD1 } = setupDb({ jobsTable: false });
    for (let i = 1; i <= 22; i++) insertAsset(sqlite, makeAsset(i));
    const sent: Array<Record<string, unknown>> = [];
    const res = await listMediaWithReferenceCountsAndS3(baseD1, { env: makeQueueEnv(sent) });
    expect(res.items).toHaveLength(22);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.type).toBe("media:backfill-refs");
    expect(getSetting(sqlite, "media.refs_backfilling")).not.toBeNull();
  });

  test("[provisional] unindexed small DB (total <= 20) with media_references runs legacy scan and marks refs_indexed", async () => {
    const { sqlite, baseD1 } = setupDb();
    const target = makeAsset(1);
    const targetId = insertAsset(sqlite, target);
    for (let i = 2; i <= 6; i++) insertAsset(sqlite, makeAsset(i));

    insertUser(sqlite, 1, "Admin", target.url);
    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, author_id, cover_image) VALUES (1, 'legacy-post', 'post', 'published', 1, ?)",
      )
      .run(target.url);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, content_md) VALUES (1, 'en', 'Legacy Post Title', '')",
      )
      .run();

    const refs = await listMediaWithReferenceCounts(baseD1);
    expect(refs).toHaveLength(6);
    const item = refs.find((i) => i.id === targetId)!;
    expect(item.referenceCount).toBe(2);
    expect(item.references).toEqual(
      expect.arrayContaining([
        { kind: "entry", id: 1, label: "Legacy Post Title" },
        { kind: "user_avatar", id: 1, label: "Admin" },
      ]),
    );
    expect(item.categories).toEqual(expect.arrayContaining(["entry", "branding"]));
    expect(getSetting(sqlite, "media.refs_indexed")).toBe("true");
    const refRows = sqlite
      .prepare("SELECT media_key, ref_kind, ref_id, ref_label FROM media_references")
      .all() as Array<{ media_key: string; ref_kind: string; ref_id: number; ref_label: string }>;
    expect(refRows).toEqual(
      expect.arrayContaining([
        { media_key: target.url, ref_kind: "entry", ref_id: 1, ref_label: "Legacy Post Title" },
        { media_key: target.url, ref_kind: "user_avatar", ref_id: 1, ref_label: "Admin" },
      ]),
    );
  });

  test("[provisional] unindexed DB without media_references table still lists assets and scans legacy refs", async () => {
    const { sqlite, baseD1 } = setupDb();
    const target = makeAsset(1);
    const targetId = insertAsset(sqlite, target);
    for (let i = 2; i <= 25; i++) insertAsset(sqlite, makeAsset(i));
    insertUser(sqlite, 1, "Admin");
    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, author_id, cover_image) VALUES (1, 'no-ref-table-post', 'post', 'published', 1, ?)",
      )
      .run(target.url);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, content_md) VALUES (1, 'en', 'No Ref Table Entry', '')",
      )
      .run();
    sqlite.exec("DROP TABLE media_references");
    setSetting(sqlite, "site.avatar", JSON.stringify(target.url));

    const res = await listMediaWithReferenceCountsAndS3(baseD1);
    expect(res.items).toHaveLength(25);
    expect(res.total).toBe(25);
    const item = res.items.find((i) => i.id === targetId)!;
    expect(item.references).toEqual(
      expect.arrayContaining([
        { kind: "entry", id: 1, label: "No Ref Table Entry" },
        { kind: "site_avatar", label: "site.avatar" },
      ]),
    );
    expect(getSetting(sqlite, "media.refs_indexed")).toBeNull();
  });

  test("[provisional] unindexed large DB with TASK_QUEUE enqueues light backfill, writes ISO flag and job, returns page refs/variants", async () => {
    const { sqlite, baseD1 } = setupDb();
    for (let i = 1; i <= 25; i++) insertAsset(sqlite, makeAsset(i));
    const firstPageAssetId = 25;
    const firstUrl = (
      sqlite.prepare("SELECT url FROM media_assets WHERE id = ?").get(firstPageAssetId) as {
        url: string;
      }
    ).url;
    insertRef(sqlite, firstUrl, "entry", 42, "Current Page Ref");
    insertVariant(sqlite, firstPageAssetId, 512, "md");
    setSetting(sqlite, "site.footer", JSON.stringify(firstUrl));

    const sent: Array<Record<string, unknown>> = [];
    const env = makeQueueEnv(sent);
    const res = await listMediaWithReferenceCountsAndS3(baseD1, { env });

    expect(res.items).toHaveLength(25);
    const item = res.items.find((i) => i.id === firstPageAssetId)!;
    expect(item.references).toEqual(
      expect.arrayContaining([
        { kind: "entry", id: 42, label: "Current Page Ref" },
        { kind: "site_footer", label: "site.footer" },
      ]),
    );
    expect(variantsOf(item).map((v) => v.width)).toEqual([512]);

    expect(sent).toHaveLength(1);
    const task = sent[0] as {
      type: string;
      data: { stage: string; offset: number };
      _job?: { id: string; generation: number; managed: boolean };
    };
    expect(task.type).toBe("media:backfill-refs");
    expect(task.data).toMatchObject({ stage: "light", offset: 0 });

    const backfilling = getSetting(sqlite, "media.refs_backfilling");
    expect(backfilling).not.toBeNull();
    expect(Number.isFinite(Date.parse(backfilling!))).toBe(true);
    expect(new Date(backfilling!).toISOString()).toBe(backfilling!);

    const jobs = sqlite
      .prepare(
        "SELECT id, type, status, generation FROM background_jobs WHERE type = 'media:backfill-refs'",
      )
      .all() as Array<{ id: string; type: string; status: string; generation: number }>;
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.status).toBe("queued");
    expect(task._job).toMatchObject({
      id: jobs[0]!.id,
      generation: jobs[0]!.generation,
      managed: true,
    });
    expect(getSetting(sqlite, "media.refs_indexed")).not.toBe("true");
  });

  test("[provisional] unindexed large DB with recent refs_backfilling (<5 min) does NOT re-enqueue", async () => {
    const { sqlite, baseD1 } = setupDb();
    for (let i = 1; i <= 25; i++) insertAsset(sqlite, makeAsset(i));
    const recent = new Date(Date.now() - 60_000).toISOString();
    setSetting(sqlite, "media.refs_backfilling", recent);
    const sent: Array<Record<string, unknown>> = [];

    const res = await listMediaWithReferenceCountsAndS3(baseD1, { env: makeQueueEnv(sent) });
    expect(res.items).toHaveLength(25);
    expect(sent).toHaveLength(0);
    expect(getSetting(sqlite, "media.refs_backfilling")).toBe(recent);
  });

  test("[provisional] unindexed large DB with stale refs_backfilling (>=5 min) DOES re-enqueue", async () => {
    const { sqlite, baseD1 } = setupDb();
    for (let i = 1; i <= 25; i++) insertAsset(sqlite, makeAsset(i));
    const stale = new Date(Date.now() - 6 * 60_000).toISOString();
    setSetting(sqlite, "media.refs_backfilling", stale);
    const sent: Array<Record<string, unknown>> = [];

    const res = await listMediaWithReferenceCountsAndS3(baseD1, { env: makeQueueEnv(sent) });
    expect(res.items).toHaveLength(25);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.type).toBe("media:backfill-refs");
    const updated = getSetting(sqlite, "media.refs_backfilling");
    expect(updated).not.toBe(stale);
    expect(Date.parse(updated!)).toBeGreaterThan(Date.parse(stale));
  });

  test("[provisional] unindexed large DB with existing active media:backfill-refs job does NOT enqueue duplicate", async () => {
    const { sqlite, baseD1 } = setupDb();
    for (let i = 1; i <= 25; i++) insertAsset(sqlite, makeAsset(i));
    const a1 = makeAsset(1);
    insertRef(sqlite, a1.url, "entry", 3, "Existing Job Ref");
    sqlite
      .prepare(
        "INSERT INTO background_jobs (id, type, status, dedupe_key, generation) VALUES ('existing-backfill-job', 'media:backfill-refs', 'queued', 'media:backfill-refs', 4)",
      )
      .run();
    const sent: Array<Record<string, unknown>> = [];

    const res = await listMediaWithReferenceCountsAndS3(baseD1, { env: makeQueueEnv(sent) });
    expect(sent).toHaveLength(0);
    const count = sqlite
      .prepare("SELECT COUNT(*) AS c FROM background_jobs WHERE dedupe_key = 'media:backfill-refs'")
      .get() as { c: number };
    expect(count.c).toBe(1);
    const first = res.items.find((i) => i.id === 1)!;
    expect(first.references).toEqual([{ kind: "entry", id: 3, label: "Existing Job Ref" }]);
  });

  test("[provisional] unindexed large DB without TASK_QUEUE skips enqueue and still returns page refs/variants", async () => {
    const { sqlite, baseD1 } = setupDb();
    for (let i = 1; i <= 22; i++) insertAsset(sqlite, makeAsset(i));
    const id22 = 22;
    const url22 = (
      sqlite.prepare("SELECT url FROM media_assets WHERE id = ?").get(id22) as { url: string }
    ).url;
    insertRef(sqlite, url22, "entry", 8, "No Queue Ref");
    insertVariant(sqlite, id22, 360, "sm");

    const res = await listMediaWithReferenceCountsAndS3(baseD1, { env: {} as RinEnv });
    expect(res.items).toHaveLength(22);
    const item = res.items.find((i) => i.id === id22)!;
    expect(item.references).toEqual([{ kind: "entry", id: 8, label: "No Queue Ref" }]);
    expect(variantsOf(item).map((v) => v.width)).toEqual([360]);
    expect(getSetting(sqlite, "media.refs_backfilling")).toBeNull();
  });

  test("[provisional] boundary: total === 20 runs legacy scan and sets refs_indexed, total === 21 triggers backfill", async () => {
    const exact20 = setupDb();
    for (let i = 1; i <= 20; i++) insertAsset(exact20.sqlite, makeAsset(i));
    const a1 = exact20.sqlite.prepare("SELECT url FROM media_assets WHERE id = 1").get() as {
      url: string;
    };
    insertRef(exact20.sqlite, a1.url, "entry", 1, "Twenty Ref");
    const sent20: Array<Record<string, unknown>> = [];
    const res20 = await listMediaWithReferenceCountsAndS3(exact20.baseD1, {
      env: makeQueueEnv(sent20),
    });
    expect(res20.total).toBe(20);
    expect(getSetting(exact20.sqlite, "media.refs_indexed")).toBe("true");
    expect(getSetting(exact20.sqlite, "media.refs_backfilling")).toBeNull();
    expect(sent20).toHaveLength(0);

    const over20 = setupDb();
    for (let i = 1; i <= 21; i++) insertAsset(over20.sqlite, makeAsset(i));
    const sent21: Array<Record<string, unknown>> = [];
    const res21 = await listMediaWithReferenceCountsAndS3(over20.baseD1, {
      limit: 1,
      env: makeQueueEnv(sent21),
    });
    expect(res21.items).toHaveLength(1);
    expect(res21.total).toBe(21);
    expect(getSetting(over20.sqlite, "media.refs_indexed")).toBeNull();
    expect(getSetting(over20.sqlite, "media.refs_backfilling")).not.toBeNull();
    expect(sent21).toHaveLength(1);
    expect(sent21[0]!.type).toBe("media:backfill-refs");
  });

  test("[provisional] corrupt media.refs_backfilling timestamp triggers enqueue when total > 20 with TASK_QUEUE", async () => {
    const { sqlite, baseD1 } = setupDb();
    for (let i = 1; i <= 24; i++) insertAsset(sqlite, makeAsset(i));
    setSetting(sqlite, "media.refs_backfilling", "not-a-date-NaN");
    const sent: Array<Record<string, unknown>> = [];

    await listMediaWithReferenceCountsAndS3(baseD1, { env: makeQueueEnv(sent) });
    expect(sent).toHaveLength(1);
    const updated = getSetting(sqlite, "media.refs_backfilling");
    expect(Number.isFinite(Date.parse(updated!))).toBe(true);
  });

  test("[provisional] duplicate asset rows sharing same url or key both receive matched references", async () => {
    const { sqlite, baseD1 } = setupDb({ refsIndexed: "true" });
    sqlite.exec("DROP INDEX media_assets_key_unique");

    const sharedKey = "uploads/shared-key.webp";
    const sharedUrl = "https://cdn.example.com/shared-url.webp";
    const a1 = insertAsset(sqlite, {
      key: sharedKey,
      url: "https://cdn.example.com/unique-1.webp",
    });
    const a2 = insertAsset(sqlite, {
      key: sharedKey,
      url: "https://cdn.example.com/unique-2.webp",
    });
    const a3 = insertAsset(sqlite, { key: "uploads/unique-3.webp", url: sharedUrl });
    const a4 = insertAsset(sqlite, { key: "uploads/unique-4.webp", url: sharedUrl });

    insertRef(sqlite, sharedKey, "entry", 10, "Shared Key Ref");
    insertRef(sqlite, sharedUrl, "moment", 20, "Shared Url Ref");

    const res = await listMediaWithReferenceCountsAndS3(baseD1);
    expect(res.items).toHaveLength(4);
    expect(res.total).toBe(4);
    const byId = new Map(res.items.map((i) => [i.id, i]));
    expect(byId.get(a1)!.references).toEqual([{ kind: "entry", id: 10, label: "Shared Key Ref" }]);
    expect(byId.get(a2)!.references).toEqual([{ kind: "entry", id: 10, label: "Shared Key Ref" }]);
    expect(byId.get(a3)!.references).toEqual([{ kind: "moment", id: 20, label: "Shared Url Ref" }]);
    expect(byId.get(a4)!.references).toEqual([{ kind: "moment", id: 20, label: "Shared Url Ref" }]);
  });

  test("[provisional] missing media_variants table on legacy small DB path completes with variants: []", async () => {
    const { sqlite, baseD1 } = setupDb();
    const target = makeAsset(1);
    insertAsset(sqlite, target);
    insertAsset(sqlite, makeAsset(2));
    sqlite.exec("DROP TABLE media_variants");
    setSetting(sqlite, "site.favicon", JSON.stringify(target.url));

    const res = await listMediaWithReferenceCountsAndS3(baseD1);
    expect(res.items).toHaveLength(2);
    expect(res.items.every((i) => variantsOf(i).length === 0)).toBe(true);
    const item = res.items.find((i) => i.key === target.key)!;
    expect(item.references).toEqual([{ kind: "site_favicon", label: "site.favicon" }]);
    expect(getSetting(sqlite, "media.refs_indexed")).toBe("true");
  });

  test("stale refs_indexed='true' with missing media_references table falls back to legacy scan without throwing", async () => {
    const { sqlite, baseD1 } = setupDb({ refsIndexed: "true" });
    const target = makeAsset(1);
    const targetId = insertAsset(sqlite, target);
    insertUser(sqlite, 1, "Admin");
    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, author_id, cover_image) VALUES (1, 'stale-index-post', 'post', 'published', 1, ?)",
      )
      .run(target.url);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, content_md) VALUES (1, 'en', 'Stale Index Fallback', '')",
      )
      .run();
    sqlite.exec("DROP TABLE media_references");
    setSetting(sqlite, "site.avatar", JSON.stringify(target.url));

    const res = await listMediaWithReferenceCountsAndS3(baseD1);
    const item = res.items.find((i) => i.id === targetId)!;
    expect(refsOf(item)).toEqual(
      expect.arrayContaining([
        { kind: "entry", id: 1, label: "Stale Index Fallback" },
        { kind: "site_avatar", label: "site.avatar" },
      ]),
    );
  });

  test("backfill timestamp write failure marks newly created job failed so subsequent request can retry", async () => {
    const { sqlite, baseD1 } = setupDb();
    for (let i = 1; i <= 21; i++) insertAsset(sqlite, makeAsset(i));
    sqlite.exec(
      "CREATE TEMP TRIGGER fail_backfill_ts BEFORE INSERT ON site_settings WHEN NEW.key = 'media.refs_backfilling' BEGIN SELECT RAISE(ABORT, 'simulated throttle failure'); END",
    );
    const sent: Array<Record<string, unknown>> = [];
    const env = makeQueueEnv(sent);

    await expect(listMediaWithReferenceCountsAndS3(baseD1, { env })).rejects.toThrow(
      /simulated throttle failure/,
    );
    expect(sent).toHaveLength(0);
    const firstJob = sqlite
      .prepare("SELECT status FROM background_jobs WHERE dedupe_key = 'media:backfill-refs'")
      .get() as { status: string } | undefined;
    expect(firstJob?.status).toBe("failed");

    sqlite.exec("DROP TRIGGER fail_backfill_ts");
    await listMediaWithReferenceCountsAndS3(baseD1, { env });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.type).toBe("media:backfill-refs");
  });
});
