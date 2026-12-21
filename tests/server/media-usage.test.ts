import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { registerCommentsMediaHooks } from "../../plugins/comments/src/server/media-hooks.ts";
import { registerEntriesMediaHooks } from "../../plugins/entries/src/server/media-hooks.ts";
import { registerFriendsMediaHooks } from "../../plugins/friends/src/server/media-hooks.ts";
import { setMediaEventEmitter } from "../../plugins/media/src/lib/media-hooks.ts";
import { listMediaWithReferenceCountsAndS3 } from "../../plugins/media/src/lib/media-listing.ts";
import { extractReferencedMediaKeys } from "../../plugins/media/src/lib/media-refs.ts";
import { runMediaRefsBackfillChunk } from "../../plugins/media/src/lib/media-usage-backfill.ts";
import { registerMomentsMediaHooks } from "../../plugins/moments/src/server/media-hooks.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";

function setupDb() {
  const sqlite = new Database(":memory:");
  for (const file of [
    "../../migrations/0000_init.sql",
    "../../migrations/0001_moment_translations.sql",
    "../../migrations/0002_entry_translation_order.sql",
    "../../migrations/0005_media_variants.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, file), "utf8"));
  }
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
      entry_id INTEGER NOT NULL,
      user_id INTEGER,
      parent_id INTEGER,
      guest_name TEXT DEFAULT '' NOT NULL,
      guest_email TEXT DEFAULT '' NOT NULL,
      guest_website TEXT DEFAULT '' NOT NULL,
      content TEXT NOT NULL,
      status TEXT DEFAULT 'pending' NOT NULL,
      created_at TEXT DEFAULT '' NOT NULL,
      updated_at TEXT DEFAULT '' NOT NULL
    );
    CREATE TABLE IF NOT EXISTS moments (
      id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
      author_id INTEGER NOT NULL,
      content_md TEXT NOT NULL,
      rendered_html TEXT NOT NULL,
      media_json TEXT DEFAULT '[]' NOT NULL,
      translations_json TEXT DEFAULT '{}' NOT NULL,
      created_at TEXT DEFAULT '' NOT NULL,
      updated_at TEXT DEFAULT '' NOT NULL
    );
    CREATE TABLE IF NOT EXISTS friends (
      id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
      name TEXT NOT NULL,
      description TEXT DEFAULT '' NOT NULL,
      avatar_url TEXT NOT NULL,
      site_url TEXT NOT NULL,
      rss_url TEXT,
      user_id INTEGER,
      status TEXT DEFAULT 'pending' NOT NULL,
      health_status TEXT DEFAULT 'unknown' NOT NULL,
      last_checked_at TEXT,
      sort_order INTEGER DEFAULT 0 NOT NULL,
      created_at TEXT DEFAULT '' NOT NULL,
      updated_at TEXT DEFAULT '' NOT NULL
    );
  `);
  return {
    sqlite,
    d1: createSqliteD1Mock(sqlite) as unknown as D1Database,
  };
}

describe("listMediaWithReferenceCountsAndS3", () => {
  test("returns early when media_assets is empty", async () => {
    const { sqlite, d1 } = setupDb();
    sqlite
      .prepare(
        "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, '')",
      )
      .run("storage.s3", JSON.stringify({ bucket: "b" }));

    const res = await listMediaWithReferenceCountsAndS3(d1);
    expect(res.items).toEqual([]);
    expect(res.total).toBe(0);
    expect(res.s3Cfg).toEqual({ bucket: "b" } as never);
  });

  test("counts references accurately across all 7 sources and edge-case keys", async () => {
    const { sqlite, d1 } = setupDb();
    sqlite
      .prepare(
        "INSERT INTO users (id, username, email, password_hash, role, display_name, avatar_url) VALUES (1, 'admin', 'a@b.c', 'h', 'admin', 'Admin', '/blob/uploads/avatar.PNG')",
      )
      .run();

    sqlite
      .prepare(
        "INSERT INTO media_assets (id, key, url, mime_type, size_bytes, storage_backend, uploader_id) VALUES (?, ?, ?, 'image/png', 100, 'r2', 1)",
      )
      .run(1, "uploads/avatar.PNG", "https://cdn.example.com/uploads/avatar.PNG");
    sqlite
      .prepare(
        "INSERT INTO media_assets (id, key, url, mime_type, size_bytes, storage_backend, uploader_id) VALUES (?, ?, ?, 'image/webp', 100, 'r2', 1)",
      )
      .run(2, "uploads/no-ext-key", "/blob/uploads/no-ext-key");
    sqlite
      .prepare(
        "INSERT INTO media_assets (id, key, url, mime_type, size_bytes, storage_backend, uploader_id) VALUES (?, ?, ?, 'image/webp', 100, 'r2', 1)",
      )
      .run(3, "uploads/photo (1).webp", "https://cdn.example.com/uploads/photo (1).webp?w=400");

    // Entry 1: cover + markdown + legacy rendered_html-only translation
    sqlite
      .prepare(
        "INSERT INTO entries (id, type, slug, status, cover_image, author_id) VALUES (1, 'post', 'p1', 'published', 'https://cdn.example.com/uploads/avatar.PNG', 1)",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html) VALUES (1, 'en', 'Post 1', '', 'Hello ![](uploads/no-ext-key)', '<p>ignored</p>')",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html) VALUES (2, 'en', 'Legacy', '', '', '<img src=\"https://cdn.example.com/uploads/photo (1).webp?w=400\" />')",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO entries (id, type, slug, status, cover_image, author_id) VALUES (2, 'post', 'p2', 'published', '', 1)",
      )
      .run();

    // Moment referencing asset 1 in multiple columns (deduped to 1 ref)
    sqlite
      .prepare(
        "INSERT INTO moments (id, author_id, content_md, rendered_html, media_json, translations_json) VALUES (1, 1, 'pic /blob/uploads/avatar.PNG', '', '[\"/blob/uploads/avatar.PNG\"]', '{\"en\":{\"contentMd\":\"/blob/uploads/avatar.PNG\"}}')",
      )
      .run();

    // Friend, Comment, Site Setting
    sqlite
      .prepare(
        "INSERT INTO friends (id, name, avatar_url, site_url, status) VALUES (1, 'Alice', '/blob/uploads/avatar.PNG', 'https://alice.example', 'approved')",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO comments (id, entry_id, content, status) VALUES (1, 1, 'nice /blob/uploads/no-ext-key', 'approved')",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO comments (id, entry_id, content, status) VALUES (2, 1, 'plain text only', 'approved')",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 1, '')",
      )
      .run("site.avatar", JSON.stringify("/blob/uploads/avatar.PNG"));

    const res = await listMediaWithReferenceCountsAndS3(d1);
    const byId = new Map(res.items.map((item) => [item.id, item]));

    // Asset 1: user_avatar + entry 1 + moment 1 + friend 1 + site.avatar = 5
    expect(byId.get(1)?.referenceCount).toBe(5);
    expect(byId.get(1)?.categories).toEqual(["entry", "branding", "friend"]);

    // Asset 2 (extensionless): entry 1 + comment 1 = 2
    expect(byId.get(2)?.referenceCount).toBe(2);

    // Asset 3 (parens + query + legacy empty content_md): entry 2 = 1
    expect(byId.get(3)?.referenceCount).toBe(1);
  });

  test("scans 200 media assets across 100 large entry translations quickly", async () => {
    const { sqlite, d1 } = setupDb();
    sqlite
      .prepare(
        "INSERT INTO users (id, username, email, password_hash, role, display_name) VALUES (1, 'admin', 'a@b.c', 'h', 'admin', 'Admin')",
      )
      .run();

    const insertAsset = sqlite.prepare(
      "INSERT INTO media_assets (id, key, url, mime_type, size_bytes, storage_backend, uploader_id) VALUES (?, ?, ?, 'image/webp', 100, 'r2', 1)",
    );
    for (let i = 1; i <= 200; i++) {
      insertAsset.run(i, `uploads/2026/asset-${i}.webp`, `/blob/uploads/2026/asset-${i}.webp`);
    }

    const filler = "Lorem ipsum dolor sit amet, consectetur adipiscing elit. ".repeat(70);
    const insertEntry = sqlite.prepare(
      "INSERT INTO entries (id, type, slug, status, author_id) VALUES (?, 'post', ?, 'published', 1)",
    );
    const insertTr = sqlite.prepare(
      "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html) VALUES (?, 'en', ?, '', ?, '<p>huge html</p>')",
    );
    for (let i = 1; i <= 100; i++) {
      insertEntry.run(i, `post-${i}`);
      insertTr.run(
        i,
        `Post ${i}`,
        `${filler}\n![img](/blob/uploads/2026/asset-${i}.webp)\n${filler}`,
      );
    }

    const t0 = performance.now();
    const res = await listMediaWithReferenceCountsAndS3(d1);
    const elapsedMs = performance.now() - t0;

    expect(res.items.length).toBe(200);
    expect(res.items.find((x) => x.id === 1)?.referenceCount).toBe(1);
    expect(res.items.find((x) => x.id === 200)?.referenceCount).toBe(0);
    expect(elapsedMs).toBeLessThan(200);
  });

  test("extractReferencedMediaKeys ignores non-media dotted tokens and extracts real media refs", () => {
    const keys = extractReferencedMediaKeys([
      "Version 0.3.0 uses console.log and server.ts on xeu.life with 1.5rem spacing.",
      "![pic](/blob/uploads/2026/12/test-img.png)",
      "![](https://cdn.example.com/uploads/photo.webp?w=400)",
      "uploads/no-ext-key",
    ]);
    expect(keys).toContain("/blob/uploads/2026/12/test-img.png");
    expect(keys).toContain("uploads/2026/12/test-img.png");
    expect(keys).toContain("https://cdn.example.com/uploads/photo.webp?w=400");
    expect(keys).toContain("https://cdn.example.com/uploads/photo.webp");
    expect(keys).toContain("uploads/photo.webp");
    expect(keys).toContain("uploads/no-ext-key");
    expect(keys).not.toContain("0.3.0");
    expect(keys).not.toContain("console.log");
    expect(keys).not.toContain("server.ts");
    expect(keys).not.toContain("xeu.life");
    expect(keys).not.toContain("1.5rem");
  });

  test("enqueues chunked backfill when >20 unindexed translations exist and completes via runMediaRefsBackfillChunk", async () => {
    const { sqlite, d1 } = setupDb();
    sqlite.exec(
      readFileSync(resolve(import.meta.dir, "../../migrations/0008_perf_indexes.sql"), "utf8"),
    );
    sqlite
      .prepare(
        "INSERT INTO users (id, username, email, password_hash, role, display_name) VALUES (1, 'admin', 'a@b.c', 'h', 'admin', 'Admin')",
      )
      .run();
    const insAsset = sqlite.prepare(
      "INSERT INTO media_assets (id, key, url, mime_type, size_bytes, storage_backend, uploader_id) VALUES (?, ?, ?, 'image/png', 100, 'r2', 1)",
    );
    insAsset.run(1, "uploads/cover.png", "/blob/uploads/cover.png");
    for (let i = 2; i <= 25; i++) {
      insAsset.run(i, `uploads/extra-${i}.png`, `/blob/uploads/extra-${i}.png`);
    }
    const insEntry = sqlite.prepare(
      "INSERT INTO entries (id, type, slug, status, cover_image, author_id) VALUES (?, 'post', ?, 'published', ?, 1)",
    );
    const insTr = sqlite.prepare(
      "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html) VALUES (?, 'en', ?, '', 'body', '<p>body</p>')",
    );
    for (let i = 1; i <= 25; i++) {
      insEntry.run(i, `p-${i}`, i === 1 ? "/blob/uploads/cover.png" : null);
      insTr.run(i, `Post ${i}`);
    }

    const queued: unknown[] = [];
    const env = {
      TASK_QUEUE: {
        async send(msg: unknown) {
          queued.push(msg);
        },
      },
    } as never;

    const testEmitter = {
      async serial(name: string, payload: unknown) {
        if (name === "media:collect-live-refs") {
          registerFriendsMediaHooks(payload as never);
          registerMomentsMediaHooks(payload as never);
          registerCommentsMediaHooks(payload as never);
          registerEntriesMediaHooks(payload as never);
        }
      },
    } as never;
    setMediaEventEmitter(testEmitter);
    try {
      const first = await listMediaWithReferenceCountsAndS3(d1, { env });
      expect(first.items.length).toBe(25);
      expect(queued.length).toBe(1);
      expect(queued[0]).toEqual({
        type: "media:backfill-refs",
        data: { stage: "light", offset: 0, scannedRecords: 0, indexedRefs: 0 },
      });

      // Run 4-stage chunks manually (light -> moments -> comments -> entries) with a stub job handle
      const phases: Array<{ phase: string; meta?: Record<string, unknown> }> = [];
      const completions: Array<Record<string, unknown> | undefined> = [];
      let totalSet = 0;
      let advances = 0;
      const stubJob = {
        id: "backfill-job-1",
        generation: 1,
        isCancelled: async () => false,
        setTotal: async (n: number) => {
          totalSet = n;
        },
        setPhase: async (phase: string, meta?: Record<string, unknown>) => {
          phases.push({ phase, meta });
        },
        advance: async () => {
          advances += 1;
        },
        complete: async (meta?: Record<string, unknown>) => {
          completions.push(meta);
        },
        fail: async () => {},
      };
      const cLight = await runMediaRefsBackfillChunk(
        d1,
        env,
        0,
        10,
        "light",
        undefined,
        undefined,
        {
          job: stubJob,
          scannedRecords: 0,
          indexedRefs: 0,
        },
      );
      expect(cLight.done).toBe(false);
      expect(totalSet).toBe(4);
      expect(advances).toBe(1);
      expect(queued[1]).toMatchObject({
        type: "media:backfill-refs",
        _job: { id: "backfill-job-1", generation: 1, managed: true },
      });
      const cMoments = await runMediaRefsBackfillChunk(d1, env, 0, 20, "moments");
      expect(cMoments.done).toBe(false);
      const cComments = await runMediaRefsBackfillChunk(d1, env, 0, 20, "comments");
      expect(cComments.done).toBe(false);
      const c1 = await runMediaRefsBackfillChunk(d1, env, 0, 15, "entries");
      expect(c1.done).toBe(false);
      expect(c1.processedEntries).toBe(15);
      const c2 = await runMediaRefsBackfillChunk(d1, env, 15, 15, "entries", undefined, undefined, {
        job: stubJob,
        scannedRecords: 15,
        indexedRefs: 1,
      });
      expect(c2.done).toBe(true);
      expect(c2.processedEntries).toBe(10);
      expect(completions).toEqual([
        {
          reason: "adminMedia.taskBackfillRefsReason",
          summary: "adminMedia.taskBackfillRefsDone",
          summaryParams: { scanned: 25, refs: 1 },
        },
      ]);
      expect(phases.some((p) => p.phase === "adminMedia.backfillStageDone")).toBe(true);

      // Stale duplicate light message short-circuits cleanly once media.refs_indexed is true
      const sentBeforeDup = queued.length;
      const dupRes = await runMediaRefsBackfillChunk(
        d1,
        env,
        0,
        10,
        "light",
        undefined,
        undefined,
        {
          job: stubJob,
        },
      );
      expect(dupRes.done).toBe(true);
      expect(queued.length).toBe(sentBeforeDup);

      const indexed = sqlite
        .prepare("SELECT value_json FROM site_settings WHERE key = 'media.refs_indexed'")
        .get() as { value_json?: string } | undefined;
      expect(indexed?.value_json).toBe("true");

      const after = await listMediaWithReferenceCountsAndS3(d1, { env });
      const coverItem = after.items.find((item) => item.id === 1);
      expect(coverItem?.referenceCount).toBe(1);
    } finally {
      setMediaEventEmitter(null);
    }
  });
});
