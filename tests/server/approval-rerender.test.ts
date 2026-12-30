import { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { FastBatchContributor } from "@openrin/blog-core/fast-reader";
import { fetchEntryPageFast } from "@openrin/blog-core/fast-reader";
import {
  createWriteProvenanceTracker,
  lookupAffectedPages,
  resetProvenanceRegistry,
  syncPageInputDepsInR2,
  wrapD1ForReadTrace,
  wrapD1ForWriteTrace,
} from "@openrin/server/input-provenance";
import analyticsSsrPlugin from "../../plugins/analytics/src/ssr.tsx";
import commentsSsrPlugin from "../../plugins/comments/src/ssr.tsx";
import entriesSsrPlugin from "../../plugins/entries/src/ssr.tsx";
import { fetchFriendsPageFast } from "../../plugins/friends/src/server/fast-reader.ts";
import friendsSsrPlugin from "../../plugins/friends/src/ssr.tsx";
import { handleMirrorAfterApiMutation } from "../../plugins/r2-mirror/src/server/mirror-hooks.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";

interface BatchExtender {
  page: string;
  fn: (ctx: { db: D1Database; params: Record<string, unknown> }) => {
    statements: D1PreparedStatement[];
    parse: (results: D1Result<unknown>[], state: Record<string, unknown>) => void;
  } | null;
}

function applySsrPluginsOnly() {
  const batchExtenders: BatchExtender[] = [];
  const ssrMock = {
    addNavItem: () => () => {},
    addSlot: () => () => {},
    addPage: () => () => {},
    addLiveFragment: () => () => {},
    extendPageBatch: (page: string, fn: BatchExtender["fn"]) => {
      batchExtenders.push({ page, fn });
      return () => {};
    },
  };
  const ctx = {
    require: () => ssrMock,
    service: () => undefined,
    onDispose: () => {},
  };
  for (const plugin of [
    entriesSsrPlugin,
    commentsSsrPlugin,
    analyticsSsrPlugin,
    friendsSsrPlugin,
  ]) {
    plugin.apply(ctx as never);
  }
  const entryContributors: FastBatchContributor[] = batchExtenders
    .filter((b) => b.page === "entry")
    .map((b) => {
      let lastParse: BatchExtender["fn"] | null = null;
      let lastParsed: ReturnType<BatchExtender["fn"]> = null;
      return {
        buildStatements(session, params) {
          lastParse = b.fn;
          lastParsed = lastParse({
            db: session as unknown as D1Database,
            params: params as unknown as Record<string, unknown>,
          });
          return lastParsed?.statements ?? [];
        },
        parseResults(results, offset, state) {
          if (!lastParsed) return 0;
          const count = lastParsed.statements.length;
          lastParsed.parse(
            results.slice(offset, offset + count) as D1Result<unknown>[],
            state as unknown as Record<string, unknown>,
          );
          return count;
        },
      };
    });
  return { entryContributors };
}

function createR2Mock() {
  const store = new Map<string, string>();
  return {
    store,
    bucket: {
      async get(key: string) {
        const val = store.get(key);
        if (val === undefined) return null;
        return { text: async () => val } as unknown as R2ObjectBody;
      },
      async put(key: string, value: string | Uint8Array) {
        store.set(key, typeof value === "string" ? value : new TextDecoder().decode(value));
        return {} as R2Object;
      },
      async delete(key: string) {
        store.delete(key);
      },
    } as unknown as R2Bucket,
  };
}

function setupFullDb() {
  const sqlite = new Database(":memory:");
  for (const file of [
    "0000_init.sql",
    "0001_moment_translations.sql",
    "0002_entry_translation_order.sql",
    "0003_analytics_timeseries.sql",
    "0004_default_show_untranslated.sql",
    "0005_media_variants.sql",
    "0006_plugin_storage.sql",
    "0011_entry_password.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, `../../migrations/${file}`), "utf8"));
  }
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS page_input_deps (
      tag TEXT NOT NULL,
      path TEXT NOT NULL,
      PRIMARY KEY (tag, path)
    );
    CREATE TABLE IF NOT EXISTS comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
      entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      parent_id INTEGER,
      guest_name TEXT DEFAULT '' NOT NULL,
      guest_email TEXT DEFAULT '' NOT NULL,
      guest_website TEXT DEFAULT '' NOT NULL,
      content TEXT NOT NULL,
      status TEXT DEFAULT 'approved' NOT NULL,
      created_at TEXT DEFAULT '2026-12-01T00:00:00.000Z' NOT NULL,
      updated_at TEXT DEFAULT '2026-12-01T00:00:00.000Z' NOT NULL
    );
    CREATE TABLE IF NOT EXISTS friends (
      id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
      name TEXT NOT NULL,
      description TEXT DEFAULT '' NOT NULL,
      avatar_url TEXT NOT NULL,
      site_url TEXT NOT NULL,
      rss_url TEXT,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      status TEXT DEFAULT 'pending' NOT NULL,
      health_status TEXT DEFAULT 'unknown' NOT NULL,
      last_checked_at TEXT,
      sort_order INTEGER DEFAULT 0 NOT NULL,
      rank_key TEXT NOT NULL DEFAULT '',
      created_at TEXT DEFAULT '2026-12-01T00:00:00.000Z' NOT NULL,
      updated_at TEXT DEFAULT '2026-12-01T00:00:00.000Z' NOT NULL
    );
    CREATE TABLE IF NOT EXISTS entry_stats (
      entry_id INTEGER PRIMARY KEY NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
      pv INTEGER DEFAULT 0 NOT NULL,
      hll_data TEXT DEFAULT '' NOT NULL,
      updated_at TEXT DEFAULT '2026-12-01T00:00:00.000Z' NOT NULL
    );
    INSERT INTO users (id, username, email, password_hash, display_name, role, created_at, updated_at)
      VALUES (1, 'admin', 'admin@example.com', 'hash', 'Admin', 'owner', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');
    INSERT INTO entries (id, slug, type, status, listed, author_id, published_at, created_at, updated_at)
      VALUES
        (1, 'hello', 'post', 'published', 1, 1, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'),
        (2, 'second', 'post', 'published', 1, 1, '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z');
    INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, sort_order, updated_at)
      VALUES
        (1, 'en', 'Hello', 's', 'body', '<p>body</p>', 0, '2026-12-01T00:00:00.000Z'),
        (2, 'en', 'Second', 's', 'body', '<p>body</p>', 0, '2026-12-02T00:00:00.000Z');
    INSERT INTO friends (id, name, description, avatar_url, site_url, status)
      VALUES (1, 'Alice', 'Friend', 'https://example.com/a.png', 'https://alice.example.com', 'pending');
  `);
  return { sqlite, db: createSqliteD1Mock(sqlite) };
}

describe("approval -> re-render provenance end-to-end (SSR-only isolate)", () => {
  beforeEach(() => {
    resetProvenanceRegistry();
  });

  test("records entry-scoped comment deps with 0 comments and triggers mirror rebuild on approve/batch/edit", async () => {
    const { db } = setupFullDb();
    const { entryContributors } = applySsrPluginsOnly();
    const r2 = createR2Mock();

    // 1. Render /post/hello and /post/second with 0 approved comments in a cold SSR-only isolate
    const depsHello = new Set<string>();
    await fetchEntryPageFast(wrapD1ForReadTrace(db, depsHello), "hello", undefined, {
      type: "post",
      contributors: entryContributors,
      includeContentMd: false,
      locale: "en",
    });
    expect(depsHello.has("entry:1")).toBe(true);
    expect(depsHello.has("comments:entry:1")).toBe(true);
    expect(depsHello.has("table:comments")).toBe(false);
    expect(depsHello.has("table:entry_stats")).toBe(false);

    const depsSecond = new Set<string>();
    await fetchEntryPageFast(wrapD1ForReadTrace(db, depsSecond), "second", undefined, {
      type: "post",
      contributors: entryContributors,
      includeContentMd: false,
      locale: "en",
    });
    expect(depsSecond.has("entry:2")).toBe(true);
    expect(depsSecond.has("comments:entry:2")).toBe(true);
    expect(depsSecond.has("table:comments")).toBe(false);

    await syncPageInputDepsInR2(r2.bucket, [
      { path: "/post/hello", tags: [...depsHello] },
      { path: "/post/second", tags: [...depsSecond] },
    ]);

    // 5. Pending comment insert emits 0 mutated tags (no rebuild)
    const pendingTracker = createWriteProvenanceTracker();
    const pendingDb = wrapD1ForWriteTrace(db, pendingTracker);
    await pendingDb
      .prepare(
        "INSERT INTO comments (entry_id, guest_name, guest_email, content, status) VALUES (?, ?, ?, ?, ?)",
      )
      .bind(1, "Bob", "bob@example.com", "hi 1", "pending")
      .run();
    await pendingDb
      .prepare(
        "INSERT INTO comments (entry_id, guest_name, guest_email, content, status) VALUES (?, ?, ?, ?, ?)",
      )
      .bind(2, "Carol", "carol@example.com", "hi 2", "pending")
      .run();
    expect([...pendingTracker.mutatedTags]).toEqual([]);

    // 2. Single comment approval matches /post/hello and dispatches mirror:deps
    const approveTracker = createWriteProvenanceTracker();
    const approveDb = wrapD1ForWriteTrace(db, approveTracker);
    await approveDb
      .prepare("UPDATE comments SET status = ?, updated_at = ? WHERE id = ? RETURNING *")
      .bind("approved", "2026-12-03T00:00:00.000Z", 1)
      .all();
    expect([...approveTracker.mutatedTags]).toEqual(["comments:entry:1"]);

    const approveLookup = await lookupAffectedPages(
      db,
      [...approveTracker.mutatedTags],
      200,
      r2.bucket,
    );
    expect(approveLookup.paths).toEqual(["/post/hello"]);

    const queuedMessages: unknown[] = [];
    const env = {
      SITE_BUCKET: r2.bucket,
      MIRROR_BUCKET: r2.bucket,
      TASK_QUEUE: {
        async send(msg: unknown) {
          queuedMessages.push(msg);
        },
      },
    } as never;
    const afterRes = await handleMirrorAfterApiMutation({
      request: new Request("https://blog.example.com/api/v1/admin/comments/1", { method: "PATCH" }),
      response: new Response(JSON.stringify({ ok: true }), {
        headers: { "Content-Type": "application/json" },
      }),
      env,
      pathname: "/api/v1/admin/comments/1",
      method: "PATCH",
      origin: "https://blog.example.com",
      parsedBody: { ok: true },
      mutatedTags: [...approveTracker.mutatedTags],
      affectedPaths: approveLookup.paths,
      overflow: approveLookup.overflow,
      structuralTables: [...approveTracker.structuralTables],
    });
    expect(afterRes.headers.get("X-Rin-Task-Queued")).toBe("1");
    expect(queuedMessages.length).toBe(1);
    expect(
      (queuedMessages[0] as { type: string; data: { scope: string; paths: string[] } }).data.paths,
    ).toEqual(["/post/hello"]);

    // 3. Batch comment approval across 2 entries matches both pages
    const batchTracker = createWriteProvenanceTracker();
    const batchDb = wrapD1ForWriteTrace(db, batchTracker);
    await batchDb
      .prepare(
        "UPDATE comments SET status = ?, updated_at = ? WHERE id IN (?, ?) RETURNING id, entry_id",
      )
      .bind("approved", "2026-12-03T01:00:00.000Z", 1, 2)
      .all();
    const batchLookup = await lookupAffectedPages(
      db,
      [...batchTracker.mutatedTags],
      200,
      r2.bucket,
    );
    expect([...batchLookup.paths].sort()).toEqual(["/post/hello", "/post/second"]);

    // 4. Comment metadata edit (guest_name, guest_email) emits comments:entry:1 and matches /post/hello
    const editTracker = createWriteProvenanceTracker();
    const editDb = wrapD1ForWriteTrace(db, editTracker);
    await editDb
      .prepare(
        "UPDATE comments SET guest_name = ?, guest_email = ?, updated_at = ? WHERE id = ? RETURNING *",
      )
      .bind("Bob Updated", "bob2@example.com", "2026-12-03T02:00:00.000Z", 1)
      .all();
    expect([...editTracker.mutatedTags]).toEqual(["comments:entry:1"]);
    const editLookup = await lookupAffectedPages(db, [...editTracker.mutatedTags], 200, r2.bucket);
    expect(editLookup.paths).toEqual(["/post/hello"]);
  });

  test("friend approval matches /friends rendered in SSR-only isolate", async () => {
    const { db } = setupFullDb();
    applySsrPluginsOnly();
    const r2 = createR2Mock();

    const depsFriends = new Set<string>();
    await fetchFriendsPageFast(wrapD1ForReadTrace(db, depsFriends));
    expect(depsFriends.has("friends:list")).toBe(true);

    await syncPageInputDepsInR2(r2.bucket, [{ path: "/friends", tags: [...depsFriends] }]);

    const tracker = createWriteProvenanceTracker();
    const writeDb = wrapD1ForWriteTrace(db, tracker);
    await writeDb
      .prepare("UPDATE friends SET status = ?, updated_at = ? WHERE id = ? RETURNING *")
      .bind("approved", "2026-12-03T00:00:00.000Z", 1)
      .all();
    expect([...tracker.mutatedTags].sort()).toEqual(["friend:1", "friends:list"]);
    expect(tracker.structuralTables.size).toBe(0);

    const lookup = await lookupAffectedPages(db, [...tracker.mutatedTags], 200, r2.bucket);
    expect(lookup.paths).toEqual(["/friends"]);
  });

  test("legacy _rin_mirror_deps.json with table:friends still matches friend approval", async () => {
    const { db } = setupFullDb();
    applySsrPluginsOnly();
    const r2 = createR2Mock();

    await syncPageInputDepsInR2(r2.bucket, [
      { path: "/friends", tags: ["site:siteName", "table:friends"] },
    ]);

    const tracker = createWriteProvenanceTracker();
    const writeDb = wrapD1ForWriteTrace(db, tracker);
    await writeDb
      .prepare("UPDATE friends SET status = ?, updated_at = ? WHERE id = ? RETURNING *")
      .bind("approved", "2026-12-03T00:00:00.000Z", 1)
      .all();
    expect([...tracker.mutatedTags].sort()).toEqual(["friend:1", "friends:list"]);

    const lookup = await lookupAffectedPages(db, [...tracker.mutatedTags], 200, r2.bucket);
    expect(lookup.paths).toEqual(["/friends"]);
  });

  test("legacy _rin_mirror_deps.json with table:comments still matches single comment approval", async () => {
    const { db } = setupFullDb();
    applySsrPluginsOnly();
    const r2 = createR2Mock();

    await syncPageInputDepsInR2(r2.bucket, [
      { path: "/post/hello", tags: ["site:siteName", "table:comments"] },
    ]);

    const tracker = createWriteProvenanceTracker();
    const writeDb = wrapD1ForWriteTrace(db, tracker);
    await writeDb
      .prepare(
        "INSERT INTO comments (entry_id, guest_name, guest_email, content, status) VALUES (?, ?, ?, ?, ?)",
      )
      .bind(1, "Bob", "bob@example.com", "legacy test", "pending")
      .run();
    await writeDb
      .prepare("UPDATE comments SET status = ?, updated_at = ? WHERE id = ? RETURNING *")
      .bind("approved", "2026-12-03T00:00:00.000Z", 1)
      .all();
    expect([...tracker.mutatedTags]).toEqual(["comments:entry:1"]);

    const lookup = await lookupAffectedPages(db, [...tracker.mutatedTags], 200, r2.bucket);
    expect(lookup.paths).toEqual(["/post/hello"]);
  });
});
