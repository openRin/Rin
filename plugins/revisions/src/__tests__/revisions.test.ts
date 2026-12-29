import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import type { RinD1Database, UserDTO } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import type { RinEnv, ServerEnv } from "@openrin/server";
import { handleAppError } from "@openrin/server/errors";
import { registerRevisionsServerErrors } from "../i18n/server-errors.ts";
import { REVISIONS_MIGRATIONS } from "../migrations/index.ts";
import { createRevisionRoutes } from "../server/routes.ts";
import {
  getEntryRevisionDetail,
  listEntryRevisions,
  MAX_REVISIONS_PER_LOCALE,
  recordRevisionsOnEntryUpdate,
} from "../server/store.ts";
import type { RestoreRevisionResponseDTO, RevisionListItemDTO } from "../server/types.ts";

registerRevisionsServerErrors();

function createLocalD1(sqlite: Database): D1Database {
  const makeStmt = (sql: string) => {
    let args: unknown[] = [];
    const stmt = {
      bind(...values: unknown[]) {
        args = values;
        return stmt;
      },
      async all<T = Record<string, unknown>>() {
        const results = sqlite.prepare(sql).all(...(args as [])) as T[];
        return { results, success: true, meta: { changes: 0 } };
      },
      async first<T = unknown>() {
        const rows = sqlite.prepare(sql).all(...(args as [])) as T[];
        return rows[0] ?? null;
      },
      async run() {
        const info = sqlite.prepare(sql).run(...(args as []));
        return { results: [], success: true, meta: { changes: info.changes } };
      },
      _execInBatch() {
        if (/^\s*SELECT\b/i.test(sql) || /\bRETURNING\b/i.test(sql)) {
          const results = sqlite.prepare(sql).all(...(args as []));
          return { results, success: true, meta: { changes: 0 } };
        }
        const info = sqlite.prepare(sql).run(...(args as []));
        return { results: [], success: true, meta: { changes: info.changes } };
      },
    };
    return stmt;
  };
  return {
    prepare: makeStmt,
    async batch(stmts: Array<{ _execInBatch: () => unknown }>) {
      const out = [];
      for (const s of stmts) out.push(s._execInBatch());
      return out;
    },
  } as unknown as D1Database;
}

function createFixture() {
  const sqlite = new Database(":memory:");
  sqlite.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE users (id INTEGER PRIMARY KEY, display_name TEXT NOT NULL);
    CREATE TABLE site_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, is_public INTEGER DEFAULT 0, updated_at TEXT);
    CREATE TABLE entries (id INTEGER PRIMARY KEY, slug TEXT NOT NULL, type TEXT NOT NULL, status TEXT NOT NULL, listed INTEGER NOT NULL DEFAULT 1, author_id INTEGER NOT NULL, allow_raw_html INTEGER DEFAULT 0 NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE entry_translations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
      locale TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      ai_summary TEXT,
      content_md TEXT NOT NULL,
      rendered_html TEXT NOT NULL DEFAULT '',
      toc_json TEXT NOT NULL DEFAULT '[]',
      features_json TEXT NOT NULL DEFAULT '{}',
      render_version INTEGER NOT NULL DEFAULT 0,
      render_mode TEXT NOT NULL DEFAULT 'edge-fallback',
      plain_text TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      UNIQUE(entry_id, locale)
    );
  `);
  for (const mig of REVISIONS_MIGRATIONS) {
    sqlite.exec(mig.sql);
  }

  const now = "2026-12-18T00:00:00.000Z";
  sqlite.prepare("INSERT INTO users (id, display_name) VALUES (1, 'Alice'), (2, 'Bob')").run();
  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES ('cache.epoch', '1', 1, ?)",
    )
    .run(now);
  sqlite
    .prepare(
      "INSERT INTO entries (id, slug, type, status, author_id, updated_at) VALUES (10, 'hello', 'post', 'published', 1, ?)",
    )
    .run(now);
  sqlite
    .prepare(
      "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, updated_at) VALUES (10, 'en', 'Title V1', 'Sum V1', 'Body V1', ?)",
    )
    .run(now);

  const db = createLocalD1(sqlite);
  const queued: unknown[] = [];
  const env: RinEnv = {
    DB: db,
    TASK_QUEUE: {
      async send(msg: unknown) {
        queued.push(msg);
      },
    } as unknown as Queue<unknown>,
  };

  let activeUser: UserDTO | null = {
    id: 1,
    username: "alice",
    displayName: "Alice",
    email: null,
    avatarUrl: null,
    role: "author",
    status: "active",
    createdAt: now,
  };

  const root = new Router<ServerEnv>();
  root.onError((err, c) => handleAppError(err, c));
  root.use("*", async (c, next) => {
    c.set("db", db);
    c.set("rawDb", db);
    c.set("user", activeUser);
    await next();
  });
  root.route("/v1/admin/entries", createRevisionRoutes());

  return {
    sqlite,
    db,
    env,
    queued,
    setUser(user: UserDTO | null) {
      activeUser = user;
    },
    request: (path: string, init?: RequestInit) =>
      root.fetch(new Request(`https://rin.example${path}`, init), env),
  };
}

describe("revisions store & routes unit tests", () => {
  test("snapshots on change, skips no-op saves, and prunes to MAX_REVISIONS_PER_LOCALE", async () => {
    const { db } = createFixture();
    const rinDb = db as unknown as RinD1Database;

    const noopCount = await recordRevisionsOnEntryUpdate({
      db: rinDb,
      entryId: 10,
      actorId: 1,
      previousTranslations: [{ locale: "en", title: "Same", summary: "S", contentMd: "Body" }],
      nextTranslations: [{ locale: "en", title: "Same", summary: "S", contentMd: "Body" }],
    });
    expect(noopCount).toBe(0);
    expect(await listEntryRevisions(db, 10, "en")).toHaveLength(0);

    for (let i = 1; i <= 24; i++) {
      const recorded = await recordRevisionsOnEntryUpdate({
        db: rinDb,
        entryId: 10,
        actorId: 1,
        previousTranslations: [
          { locale: "en", title: `Old ${i}`, summary: "", contentMd: `M${i}` },
        ],
        nextTranslations: [
          { locale: "en", title: `Old ${i + 1}`, summary: "", contentMd: `M${i + 1}` },
        ],
      });
      expect(recorded).toBe(1);
    }

    const list = await listEntryRevisions(db, 10, "en");
    expect(list).toHaveLength(MAX_REVISIONS_PER_LOCALE);
    expect(list[0]?.title).toBe("Old 24");
    expect(list[list.length - 1]?.title).toBe("Old 5");

    const detail = await getEntryRevisionDetail(db, 10, list[0]!.id);
    expect(detail?.contentMd).toBe("M24");
  });

  test("enforces ownership (403 for non-owner author) and performs lossless restore", async () => {
    const { sqlite, db, queued, setUser, request } = createFixture();
    const rinDb = db as unknown as RinD1Database;

    await recordRevisionsOnEntryUpdate({
      db: rinDb,
      entryId: 10,
      actorId: 1,
      previousTranslations: [
        { locale: "en", title: "Title V0", summary: "Sum V0", contentMd: "Body V0" },
      ],
      nextTranslations: [
        { locale: "en", title: "Title V1", summary: "Sum V1", contentMd: "Body V1" },
      ],
    });

    // Non-owner Bob -> 403
    setUser({
      id: 2,
      username: "bob",
      displayName: "Bob",
      email: null,
      avatarUrl: null,
      role: "author",
      status: "active",
      createdAt: "2026-12-18T00:00:00.000Z",
    });
    expect((await request("/v1/admin/entries/10/revisions?locale=en")).status).toBe(403);

    // Owner Alice -> 200 & lossless restore
    setUser({
      id: 1,
      username: "alice",
      displayName: "Alice",
      email: null,
      avatarUrl: null,
      role: "author",
      status: "active",
      createdAt: "2026-12-18T00:00:00.000Z",
    });
    const listRes = await request("/v1/admin/entries/10/revisions?locale=en");
    expect(listRes.status).toBe(200);
    const { items } = (await listRes.json()) as { items: RevisionListItemDTO[] };
    expect(items).toHaveLength(1);

    const restoreRes = await request(`/v1/admin/entries/10/revisions/${items[0]!.id}/restore`, {
      method: "POST",
    });
    expect(restoreRes.status).toBe(200);
    const body = (await restoreRes.json()) as RestoreRevisionResponseDTO;
    expect(body.title).toBe("Title V0");
    expect(body.contentMd).toBe("Body V0");
    expect(queued).toEqual([
      { type: "entries:compile-translation", data: { entryId: 10, locale: "en" } },
    ]);

    const updated = sqlite
      .prepare(
        "SELECT title, content_md FROM entry_translations WHERE entry_id = 10 AND locale = 'en'",
      )
      .get() as { title: string; content_md: string };
    expect(updated).toEqual({ title: "Title V0", content_md: "Body V0" });

    const afterList = await listEntryRevisions(db, 10, "en");
    expect(afterList).toHaveLength(2);
    expect(afterList.some((r) => r.reason === "before-restore" && r.title === "Title V1")).toBe(
      true,
    );

    // Restoring a draft entry must NOT bump cache_epoch
    sqlite.prepare("UPDATE entries SET status = 'draft' WHERE id = 10").run();
    const epochBefore = (
      sqlite.prepare("SELECT value_json FROM site_settings WHERE key = 'cache.epoch'").get() as {
        value_json: string;
      } | null
    )?.value_json;
    const draftRestoreRes = await request(
      `/v1/admin/entries/10/revisions/${afterList[0]!.id}/restore`,
      { method: "POST" },
    );
    expect(draftRestoreRes.status).toBe(200);
    expect(((await draftRestoreRes.json()) as RestoreRevisionResponseDTO).cacheEpoch).toBe(0);
    const epochAfter = (
      sqlite.prepare("SELECT value_json FROM site_settings WHERE key = 'cache.epoch'").get() as {
        value_json: string;
      } | null
    )?.value_json;
    expect(epochAfter).toBe(epochBefore);
  });

  test("blocks cross-entry IDOR across detail, restore, and delete routes", async () => {
    const { sqlite, db, setUser, request } = createFixture();
    const rinDb = db as unknown as RinD1Database;
    const now = "2026-12-18T00:00:00.000Z";

    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, author_id, updated_at) VALUES (20, 'bob-post', 'post', 'draft', 2, ?)",
      )
      .run(now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, updated_at) VALUES (20, 'en', 'Bob V1', '', 'Bob body', ?)",
      )
      .run(now);

    await recordRevisionsOnEntryUpdate({
      db: rinDb,
      entryId: 10,
      actorId: 1,
      previousTranslations: [{ locale: "en", title: "Alice Secret", summary: "", contentMd: "A" }],
      nextTranslations: [{ locale: "en", title: "Alice V2", summary: "", contentMd: "A2" }],
    });
    const aliceRevs = await listEntryRevisions(db, 10, "en");
    const aliceRevId = aliceRevs[0]!.id;

    // Bob owns entry 20 and attempts to access Alice's revId via entry 20
    setUser({
      id: 2,
      username: "bob",
      displayName: "Bob",
      email: null,
      avatarUrl: null,
      role: "author",
      status: "active",
      createdAt: now,
    });

    expect((await request(`/v1/admin/entries/20/revisions/${aliceRevId}`)).status).toBe(404);
    expect(
      (
        await request(`/v1/admin/entries/20/revisions/${aliceRevId}/restore`, {
          method: "POST",
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await request(`/v1/admin/entries/20/revisions/${aliceRevId}`, {
          method: "DELETE",
        })
      ).status,
    ).toBe(404);

    // Alice's revision remains untouched
    expect(await getEntryRevisionDetail(db, 10, aliceRevId)).not.toBeNull();
  });

  test("appends to caller write batch when statements array is provided and restores deleted locale rows", async () => {
    const { sqlite, db, queued, request } = createFixture();
    const rinDb = db as unknown as RinD1Database;
    const batch: unknown[] = [];

    const recorded = await recordRevisionsOnEntryUpdate({
      db: rinDb,
      entryId: 10,
      actorId: 1,
      nowIso: "2026-12-18T12:00:00.000Z",
      statements: batch,
      previousTranslations: [
        { locale: "ja", title: "削除されたタイトル", summary: "要約", contentMd: "本文" },
      ],
      nextTranslations: [],
    });
    expect(recorded).toBe(1);
    expect(batch).toHaveLength(2); // INSERT + PRUNE appended, not executed yet
    expect(await listEntryRevisions(db, 10, "ja")).toHaveLength(0);

    await db.batch(batch as D1PreparedStatement[]);
    const jaList = await listEntryRevisions(db, 10, "ja");
    expect(jaList).toHaveLength(1);

    // Restore deleted 'ja' locale translation (current === null INSERT branch)
    const restoreRes = await request(`/v1/admin/entries/10/revisions/${jaList[0]!.id}/restore`, {
      method: "POST",
    });
    expect(restoreRes.status).toBe(200);
    const restoredRow = sqlite
      .prepare(
        "SELECT title, summary, content_md FROM entry_translations WHERE entry_id = 10 AND locale = 'ja'",
      )
      .get() as { title: string; summary: string; content_md: string } | null;
    expect(restoredRow).toEqual({
      title: "削除されたタイトル",
      summary: "要約",
      content_md: "本文",
    });
    expect(queued).toContainEqual({
      type: "entries:compile-translation",
      data: { entryId: 10, locale: "ja" },
    });
  });

  test("returns 409 without side effects when entry_translations changes concurrently during restore", async () => {
    const { sqlite, db, queued, request } = createFixture();
    const rinDb = db as unknown as RinD1Database;

    await recordRevisionsOnEntryUpdate({
      db: rinDb,
      entryId: 10,
      actorId: 1,
      previousTranslations: [
        { locale: "en", title: "Title V0", summary: "Sum V0", contentMd: "Body V0" },
      ],
      nextTranslations: [
        { locale: "en", title: "Title V1", summary: "Sum V1", contentMd: "Body V1" },
      ],
    });
    const [rev] = await listEntryRevisions(db, 10, "en");
    const epochBefore = (
      sqlite.prepare("SELECT value_json FROM site_settings WHERE key = 'cache.epoch'").get() as {
        value_json: string;
      }
    ).value_json;

    const origBatch = db.batch.bind(db);
    let batchCall = 0;
    db.batch = (async (stmts: D1PreparedStatement[]) => {
      batchCall += 1;
      if (batchCall === 2) {
        sqlite
          .prepare(
            "UPDATE entry_translations SET title = 'Concurrent Edit', updated_at = '2026-12-22T01:00:00.000Z' WHERE entry_id = 10 AND locale = 'en'",
          )
          .run();
      }
      return origBatch(stmts);
    }) as D1Database["batch"];

    const res = await request(`/v1/admin/entries/10/revisions/${rev!.id}/restore`, {
      method: "POST",
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe("CONFLICT");

    const row = sqlite
      .prepare("SELECT title FROM entry_translations WHERE entry_id = 10 AND locale = 'en'")
      .get() as { title: string };
    expect(row.title).toBe("Concurrent Edit");

    const afterRevs = await listEntryRevisions(db, 10, "en");
    expect(afterRevs).toHaveLength(1);
    expect(afterRevs.some((r) => r.reason === "before-restore")).toBe(false);

    const epochAfter = (
      sqlite.prepare("SELECT value_json FROM site_settings WHERE key = 'cache.epoch'").get() as {
        value_json: string;
      }
    ).value_json;
    expect(epochAfter).toBe(epochBefore);
    expect(queued).toHaveLength(0);
  });

  test("returns 409 via ON CONFLICT DO NOTHING when deleted locale is recreated concurrently", async () => {
    const { sqlite, db, queued, request } = createFixture();
    const rinDb = db as unknown as RinD1Database;

    await recordRevisionsOnEntryUpdate({
      db: rinDb,
      entryId: 10,
      actorId: 1,
      previousTranslations: [{ locale: "ja", title: "Old JA", summary: "", contentMd: "old" }],
      nextTranslations: [],
    });
    const [rev] = await listEntryRevisions(db, 10, "ja");

    const origBatch = db.batch.bind(db);
    let batchCall = 0;
    db.batch = (async (stmts: D1PreparedStatement[]) => {
      batchCall += 1;
      if (batchCall === 2) {
        sqlite
          .prepare(
            "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, updated_at) VALUES (10, 'ja', 'New JA', '', 'new', '2026-12-22T02:00:00.000Z')",
          )
          .run();
      }
      return origBatch(stmts);
    }) as D1Database["batch"];

    const res = await request(`/v1/admin/entries/10/revisions/${rev!.id}/restore`, {
      method: "POST",
    });
    expect(res.status).toBe(409);

    const row = sqlite
      .prepare("SELECT title FROM entry_translations WHERE entry_id = 10 AND locale = 'ja'")
      .get() as { title: string };
    expect(row.title).toBe("New JA");
    expect(queued).toHaveLength(0);
  });

  test("returns 200 with committed restore when post-commit queue enqueue fails", async () => {
    const { sqlite, db, env, request } = createFixture();
    const rinDb = db as unknown as RinD1Database;

    await recordRevisionsOnEntryUpdate({
      db: rinDb,
      entryId: 10,
      actorId: 1,
      previousTranslations: [
        { locale: "en", title: "Title V0", summary: "Sum V0", contentMd: "Body V0" },
      ],
      nextTranslations: [
        { locale: "en", title: "Title V1", summary: "Sum V1", contentMd: "Body V1" },
      ],
    });
    const [rev] = await listEntryRevisions(db, 10, "en");

    env.TASK_QUEUE = {
      async send() {
        throw new Error("queue unavailable");
      },
    } as unknown as Queue<unknown>;

    const warnings: unknown[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args);
    };
    try {
      const res = await request(`/v1/admin/entries/10/revisions/${rev!.id}/restore`, {
        method: "POST",
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as RestoreRevisionResponseDTO;
      expect(body.title).toBe("Title V0");
    } finally {
      console.warn = origWarn;
    }

    const row = sqlite
      .prepare(
        "SELECT title, render_version FROM entry_translations WHERE entry_id = 10 AND locale = 'en'",
      )
      .get() as { title: string; render_version: number };
    expect(row).toEqual({ title: "Title V0", render_version: 0 });
    expect(warnings.length).toBeGreaterThanOrEqual(1);
  });

  test("restore contains writeProvenance for draft, unlisted published, and listed published entries", async () => {
    const { sqlite, db, env } = createFixture();
    const now = "2026-12-18T00:00:00.000Z";
    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, listed, author_id, updated_at) VALUES (20, 'draft-post', 'post', 'draft', 1, 1, ?), (21, 'unlisted-post', 'post', 'published', 0, 1, ?)",
      )
      .run(now, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, updated_at) VALUES (20, 'en', 'Draft V1', '', 'D1', ?), (21, 'en', 'Unlisted V1', '', 'U1', ?)",
      )
      .run(now, now);
    const rinDb = db as unknown as RinD1Database;
    for (const id of [10, 20, 21]) {
      await recordRevisionsOnEntryUpdate({
        db: rinDb,
        entryId: id,
        actorId: 1,
        previousTranslations: [
          { locale: "en", title: `Old ${id}`, summary: "", contentMd: `OldBody ${id}` },
        ],
        nextTranslations: [
          { locale: "en", title: `New ${id}`, summary: "", contentMd: `NewBody ${id}` },
        ],
      });
    }

    const restoreWithTracker = async (entryId: number) => {
      const [rev] = await listEntryRevisions(db, entryId, "en");
      const tracker = {
        mutatedTags: new Set<string>(),
        structuralTables: new Set<string>(),
      };
      const trackedDb = {
        prepare: (sqlText: string) => {
          const stmt = db.prepare(sqlText) as D1PreparedStatement & { _sql?: string };
          stmt._sql = sqlText;
          return stmt;
        },
        async batch(stmts: Array<D1PreparedStatement & { _sql?: string }>) {
          const hasWrite = stmts.some((s) => /^\s*(?:INSERT|UPDATE|DELETE)\b/i.test(s._sql ?? ""));
          if (hasWrite) {
            tracker.mutatedTags.add(`entry:${entryId}`);
            tracker.mutatedTags.add("entries:list");
            tracker.mutatedTags.add("tags:list");
            tracker.mutatedTags.add("table:entries");
            tracker.mutatedTags.add("table:entry_translations");
            tracker.structuralTables.add("entries");
            tracker.structuralTables.add("entry_translations");
          }
          return db.batch(stmts);
        },
      } as unknown as D1Database;
      const app = new Router<ServerEnv>();
      app.onError(handleAppError);
      app.use("*", async (c, next) => {
        c.set("db", trackedDb as never);
        c.set("rawDb", db);
        c.set("user", {
          id: 1,
          username: "alice",
          displayName: "Alice",
          email: "alice@example.com",
          role: "author",
          status: "active",
          avatarUrl: null,
          createdAt: now,
        } satisfies UserDTO);
        c.set("writeProvenance", tracker as never);
        await next();
      });
      app.route("/v1/admin/entries", createRevisionRoutes());
      const res = await app.fetch(
        new Request(
          `https://rin.example/v1/admin/entries/${entryId}/revisions/${rev!.id}/restore`,
          {
            method: "POST",
          },
        ),
        env as never,
        { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
      );
      expect(res.status).toBe(200);
      return tracker;
    };

    const draftTracker = await restoreWithTracker(20);
    expect([...draftTracker.mutatedTags]).toEqual([]);
    expect([...draftTracker.structuralTables]).toEqual([]);

    const unlistedTracker = await restoreWithTracker(21);
    expect(unlistedTracker.mutatedTags.has("entry:21")).toBe(true);
    expect(unlistedTracker.mutatedTags.has("entries:list")).toBe(false);
    expect(unlistedTracker.mutatedTags.has("tags:list")).toBe(false);
    expect(unlistedTracker.mutatedTags.has("table:entry_translations")).toBe(false);

    const listedTracker = await restoreWithTracker(10);
    expect(listedTracker.mutatedTags.has("entry:10")).toBe(true);
    expect(listedTracker.mutatedTags.has("entries:list")).toBe(true);
  });
});
