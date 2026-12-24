import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { PublishedAtSchema, UpsertEntrySchema } from "@openrin/blog-core/contracts";
import { Router } from "@openrin/contracts/router";
import * as v from "@openrin/contracts/validate";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import { RENDER_VERSION } from "@openrin/markdown/text";
import type { ServerEnv } from "@openrin/server";
import { AppError } from "@openrin/server/errors";
import { BUNDLED_PLUGIN_MIGRATIONS } from "../../../../.rin/generated/plugin-migrations.ts";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { createMockTaskQueue } from "../../../../tests/server/test-plugins.ts";
import {
  buildUpsertEntryPayload,
  datetimeLocalToIso,
  isFutureIsoTimestamp,
  isoToDatetimeLocal,
} from "../admin/entry-editor-helpers.ts";
import { registerEntryCreateRoute } from "../server/entries-create.ts";
import { registerEntryUpdateRoute } from "../server/entries-update.ts";

function createHarness(seedSql?: string) {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const m of [...BUNDLED_MIGRATIONS, ...BUNDLED_PLUGIN_MIGRATIONS]) {
    sqlite.exec(m.sql);
  }
  const now = "2026-01-01T00:00:00.000Z";
  sqlite.exec(`
    INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at)
    VALUES (1, 'admin', 'Admin', 'h', 'admin', 'active', '${now}', '${now}');
    INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES
      ('site.initialized', 'true', 1, '${now}'),
      ('cache.epoch', '1', 1, '${now}'),
      ('i18n.config', '{"defaultLocale":"en","enabledLocales":["en"]}', 1, '${now}');
  `);
  if (seedSql) sqlite.exec(seedSql);

  const db = createSqliteD1Mock(sqlite);
  const queue = createMockTaskQueue();
  const app = new Router<ServerEnv>();
  app.use("*", async (c, next) => {
    c.set("user", { id: 1, role: "admin" } as never);
    c.set("db", db as never);
    c.set("rawDb", db as never);
    await next();
  });
  app.onError((err, c) => {
    if (err instanceof AppError) {
      return c.json(
        { code: err.code, messageKey: err.messageKey, params: err.params },
        err.status as never,
      );
    }
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
  });
  registerEntryCreateRoute(app);
  registerEntryUpdateRoute(app);

  async function send(method: "POST" | "PUT", path: string, body: Record<string, unknown>) {
    const res = await app.fetch(
      new Request(`http://localhost${path}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      { DB: db, TASK_QUEUE: queue.binding } as never,
    );
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  }

  return {
    send,
    entryRow: (id: number) =>
      sqlite.prepare("SELECT * FROM entries WHERE id = ?").get(id) as Record<
        string,
        unknown
      > | null,
    close: () => sqlite.close(),
  };
}

function basePayload(overrides: Record<string, unknown> = {}) {
  return {
    slug: "time-test",
    type: "post",
    status: "published",
    pinned: false,
    listed: true,
    translations: [{ locale: "en", title: "Time Test", summary: "", contentMd: "Hello" }],
    ...overrides,
  };
}

describe("PublishedAtSchema & UpsertEntrySchema", () => {
  test("normalizes valid ISO timestamps to UTC and empty strings to null", () => {
    expect(v.safeParse(PublishedAtSchema, "2026-04-19T08:30:00Z")).toEqual({
      success: true,
      output: "2026-04-19T08:30:00.000Z",
    });
    expect(v.safeParse(PublishedAtSchema, "2026-04-19T16:30:00+08:00")).toEqual({
      success: true,
      output: "2026-04-19T08:30:00.000Z",
    });
    expect(v.safeParse(PublishedAtSchema, "  ")).toEqual({ success: true, output: null });

    const omitted = v.safeParse(UpsertEntrySchema, basePayload());
    expect(omitted.success).toBe(true);
    if (omitted.success) expect(omitted.output.publishedAt).toBeUndefined();

    const explicitNull = v.safeParse(UpsertEntrySchema, basePayload({ publishedAt: null }));
    expect(explicitNull.success).toBe(true);
    if (explicitNull.success) expect(explicitNull.output.publishedAt).toBeNull();
  });

  test("rejects invalid calendar dates and non-ISO strings", () => {
    for (const bad of [
      "not-a-date",
      "2026-02-30T10:00:00Z",
      "2026-13-01T00:00:00Z",
      "2026-04-19",
      "2026-04-19T25:00:00Z",
      "2026-04-19T10:00:00+24:00",
    ]) {
      expect(v.safeParse(PublishedAtSchema, bad).success).toBe(false);
    }
  });
});

describe("publish time helpers", () => {
  test("round-trips local datetime-local values and detects future timestamps", () => {
    const iso = datetimeLocalToIso("2026-07-04T15:45");
    expect(iso).not.toBeNull();
    expect(isoToDatetimeLocal(iso)).toBe("2026-07-04T15:45");
    expect(datetimeLocalToIso("")).toBeNull();
    expect(datetimeLocalToIso("2026-02-30T12:00")).toBeNull();
    expect(isoToDatetimeLocal(null)).toBe("");
    expect(isoToDatetimeLocal("invalid")).toBe("");

    const nowMs = Date.parse("2026-06-01T00:00:00.000Z");
    expect(isFutureIsoTimestamp("2026-06-01T00:00:01.000Z", nowMs)).toBe(true);
    expect(isFutureIsoTimestamp("2026-05-31T23:59:59.000Z", nowMs)).toBe(false);
    expect(isFutureIsoTimestamp(null, nowMs)).toBe(false);

    const payload = buildUpsertEntryPayload({
      slug: "hello",
      type: "post",
      status: "draft",
      pinned: false,
      listed: true,
      coverImage: "",
      publishedAt: "2026-04-19T08:30:00.000Z",
      tagsText: "",
      translations: [{ locale: "en", title: "Hi", summary: "", aiSummary: "", contentMd: "Body" }],
    });
    expect(payload.publishedAt).toBe("2026-04-19T08:30:00.000Z");
  });
});

describe("POST/PUT publish time invariants", () => {
  test("POST persists explicit normalized publishedAt and defaults appropriately", async () => {
    const h = createHarness();
    try {
      const explicitPublished = await h.send(
        "POST",
        "/",
        basePayload({ slug: "pub-offset", publishedAt: "2026-04-19T16:30:00+08:00" }),
      );
      expect(explicitPublished.status).toBe(201);
      expect(explicitPublished.json.publishedAt).toBe("2026-04-19T08:30:00.000Z");
      expect(h.entryRow(Number(explicitPublished.json.id))?.published_at).toBe(
        "2026-04-19T08:30:00.000Z",
      );

      const explicitDraft = await h.send(
        "POST",
        "/",
        basePayload({
          slug: "draft-time",
          status: "draft",
          publishedAt: "2027-01-01T00:00:00Z",
        }),
      );
      expect(explicitDraft.status).toBe(201);
      expect(explicitDraft.json.publishedAt).toBe("2027-01-01T00:00:00.000Z");

      const defaultDraft = await h.send(
        "POST",
        "/",
        basePayload({ slug: "draft-none", status: "draft" }),
      );
      expect(defaultDraft.status).toBe(201);
      expect(defaultDraft.json.publishedAt).toBeNull();
      expect(h.entryRow(Number(defaultDraft.json.id))?.published_at).toBeNull();

      const defaultPub = await h.send(
        "POST",
        "/",
        basePayload({ slug: "pub-now", status: "published" }),
      );
      expect(defaultPub.status).toBe(201);
      expect(typeof defaultPub.json.publishedAt).toBe("string");

      const bad = await h.send(
        "POST",
        "/",
        basePayload({ slug: "bad-time", publishedAt: "2026-02-30T00:00:00Z" }),
      );
      expect(bad.status).toBe(400);
    } finally {
      h.close();
    }
  });

  test("PUT preserves omitted publishedAt, updates explicit, clears draft on null, and resets published on null", async () => {
    const initial = "2026-03-10T12:00:00.123Z";
    const h = createHarness(`
      INSERT INTO entries (id, slug, type, status, author_id, pinned, pinned_at, listed, allow_raw_html, published_at, created_at, updated_at)
      VALUES
        (1, 'draft-1', 'post', 'draft', 1, 0, NULL, 1, 0, '${initial}', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
        (2, 'pub-1', 'post', 'published', 1, 0, NULL, 1, 0, '${initial}', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
      INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, render_version, render_mode, plain_text, sort_order, updated_at)
      VALUES
        (1, 'en', 'Draft 1', '', 'Body', '<p>Body</p>', ${RENDER_VERSION}, 'worker', 'Body', 0, '2026-01-01T00:00:00.000Z'),
        (2, 'en', 'Pub 1', '', 'Body', '<p>Body</p>', ${RENDER_VERSION}, 'worker', 'Body', 0, '2026-01-01T00:00:00.000Z');
    `);
    try {
      const preserve = await h.send("PUT", "/1", basePayload({ slug: "draft-1", status: "draft" }));
      expect(preserve.status).toBe(200);
      expect(preserve.json.publishedAt).toBe(initial);
      expect(h.entryRow(1)?.published_at).toBe(initial);

      const updateOffset = await h.send(
        "PUT",
        "/1",
        basePayload({ slug: "draft-1", status: "draft", publishedAt: "2026-05-01T08:00:00+08:00" }),
      );
      expect(updateOffset.status).toBe(200);
      expect(updateOffset.json.publishedAt).toBe("2026-05-01T00:00:00.000Z");

      const clearDraft = await h.send(
        "PUT",
        "/1",
        basePayload({ slug: "draft-1", status: "draft", publishedAt: null }),
      );
      expect(clearDraft.status).toBe(200);
      expect(clearDraft.json.publishedAt).toBeNull();
      expect(h.entryRow(1)?.published_at).toBeNull();

      const resetPub = await h.send(
        "PUT",
        "/2",
        basePayload({ slug: "pub-1", status: "published", publishedAt: null }),
      );
      expect(resetPub.status).toBe(200);
      expect(typeof resetPub.json.publishedAt).toBe("string");
      expect(resetPub.json.publishedAt).not.toBe(initial);

      const invalid = await h.send(
        "PUT",
        "/2",
        basePayload({ slug: "pub-1", status: "published", publishedAt: "nope" }),
      );
      expect(invalid.status).toBe(400);
    } finally {
      h.close();
    }
  });
});
