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
    };
    return stmt;
  };
  return {
    prepare: makeStmt,
    async batch(stmts: Array<{ all: () => Promise<unknown> }>) {
      const out = [];
      for (const s of stmts) out.push(await s.all());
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
    CREATE TABLE entries (id INTEGER PRIMARY KEY, slug TEXT NOT NULL, type TEXT NOT NULL, status TEXT NOT NULL, author_id INTEGER NOT NULL, updated_at TEXT NOT NULL);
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
      updated_at TEXT NOT NULL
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
  });
});
