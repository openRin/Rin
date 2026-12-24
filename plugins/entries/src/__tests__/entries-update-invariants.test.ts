import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { Router } from "@openrin/contracts/router";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import { RENDER_VERSION } from "@openrin/markdown/text";
import type { ServerEnv } from "@openrin/server";
import { AppError } from "@openrin/server/errors";
import { BUNDLED_PLUGIN_MIGRATIONS } from "../../../../.rin/generated/plugin-migrations.ts";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { createMockTaskQueue } from "../../../../tests/server/test-plugins.ts";
import { registerEntryUpdateRoute } from "../server/entries-update.ts";
import { verifyEntryPassword } from "../server/entry-password.ts";

interface HarnessOptions {
  user?: { id: number; role: "admin" | "member" | "author" | "editor" };
  hasQueue?: boolean;
  dropColumns?: { entries?: Array<"pinned_at" | "allow_raw_html"> };
  beforeUpdateThrows?: boolean;
  seedSql?: string;
}

function createHarness(opts: HarnessOptions = {}) {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const m of [...BUNDLED_MIGRATIONS, ...BUNDLED_PLUGIN_MIGRATIONS]) {
    sqlite.exec(m.sql);
  }
  const now = "2026-01-01T00:00:00.000Z";
  sqlite.exec(`
    INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES
      (1, 'admin', 'Admin', 'h', 'admin', 'active', '${now}', '${now}'),
      (2, 'alice', 'Alice', 'h', 'author', 'active', '${now}', '${now}'),
      (3, 'bob', 'Bob', 'h', 'author', 'active', '${now}', '${now}');
    INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES
      ('site.initialized', 'true', 1, '${now}'),
      ('cache.epoch', '5', 1, '${now}'),
      ('i18n.config', '{"defaultLocale":"en","enabledLocales":["en","zh-CN"]}', 1, '${now}');
    INSERT INTO categories (id, slug, name) VALUES (1, 'notes', 'Notes'), (2, 'dev', 'Dev');
  `);
  if (opts.seedSql) sqlite.exec(opts.seedSql);
  if (opts.dropColumns?.entries?.length) {
    for (const col of opts.dropColumns.entries) {
      const idxs = sqlite
        .prepare(
          "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'entries'",
        )
        .all() as Array<{ name: string; sql: string | null }>;
      for (const idx of idxs) {
        if (idx.sql?.includes(col)) sqlite.exec(`DROP INDEX IF EXISTS "${idx.name}";`);
      }
      sqlite.exec(`ALTER TABLE entries DROP COLUMN ${col};`);
    }
  }

  const baseDb = createSqliteD1Mock(sqlite);
  let batchCalls = 0;
  let prepareCalls = 0;
  const db = new Proxy(baseDb, {
    get(target, prop, receiver) {
      if (prop === "batch") {
        return (...args: Parameters<D1Database["batch"]>) => {
          batchCalls += 1;
          return target.batch(...args);
        };
      }
      if (prop === "prepare") {
        return (...args: Parameters<D1Database["prepare"]>) => {
          prepareCalls += 1;
          return target.prepare(...args);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  const events: Array<{ kind: string; name: string; payload: Record<string, unknown> }> = [];
  const pluginHost = {
    kernel: {
      events: {
        async serial(name: string, payload: Record<string, unknown>) {
          events.push({ kind: "serial", name, payload });
          if (name === "entry:before-update" && opts.beforeUpdateThrows) {
            throw new Error("boom in before-update");
          }
          if (name === "entry:write-batch") {
            const stmts = payload.statements as D1PreparedStatement[];
            stmts.push(
              db
                .prepare(
                  "INSERT OR REPLACE INTO site_settings (key, value_json, is_public) VALUES (?, ?, 0)",
                )
                .bind("plugin.hook.ran", JSON.stringify(payload.entryId)),
            );
          }
        },
        async parallel(name: string, payload: Record<string, unknown>) {
          events.push({ kind: "parallel", name, payload });
        },
      },
    },
  };

  const queue = opts.hasQueue === false ? null : createMockTaskQueue();
  const app = new Router<ServerEnv>();
  app.use("*", async (c, next) => {
    c.set("user", (opts.user ?? { id: 1, role: "admin" }) as never);
    c.set("db", db as never);
    c.set("rawDb", db as never);
    c.set("pluginHost", pluginHost as never);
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
  registerEntryUpdateRoute(app);

  async function put(id: string | number, body: Record<string, unknown>) {
    const env = {
      DB: db,
      ...(queue ? { TASK_QUEUE: queue.binding } : {}),
    };
    const res = await app.fetch(
      new Request(`http://localhost/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      env as never,
    );
    const json = (await res.json()) as Record<string, unknown>;
    return {
      status: res.status,
      json,
      deferMirror: res.headers.get("X-Rin-Task-Defer-Mirror"),
    };
  }

  return {
    sqlite,
    queue,
    events,
    put,
    stats: () => ({ batchCalls, prepareCalls }),
    entryRow: (id: number) =>
      sqlite.prepare("SELECT * FROM entries WHERE id = ?").get(id) as Record<
        string,
        unknown
      > | null,
    translationRows: (id: number) =>
      sqlite
        .prepare("SELECT * FROM entry_translations WHERE entry_id = ? ORDER BY locale ASC")
        .all(id) as Array<Record<string, unknown>>,
    settingValue: (key: string) =>
      (
        sqlite.prepare("SELECT value_json FROM site_settings WHERE key = ?").get(key) as {
          value_json: string;
        } | null
      )?.value_json ?? null,
    close: () => sqlite.close(),
  };
}

function basePayload(overrides: Record<string, unknown> = {}) {
  return {
    slug: "hello",
    type: "post",
    status: "published",
    pinned: false,
    listed: true,
    translations: [{ locale: "en", title: "Hello", summary: "Sum", contentMd: "Body text" }],
    ...overrides,
  };
}

const DEFAULT_SEED = `
  INSERT INTO entries (id, slug, type, status, author_id, pinned, pinned_at, listed, allow_raw_html, published_at, created_at, updated_at)
  VALUES (1, 'hello', 'post', 'published', 2, 0, NULL, 1, 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
  INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, render_version, render_mode, plain_text, sort_order, updated_at)
  VALUES (1, 'en', 'Hello', 'Sum', 'Body text', '<p>Body text</p>', ${RENDER_VERSION}, 'worker', 'Body text', 0, '2026-01-01T00:00:00.000Z');
`;

describe("entries-update route invariants (black-box)", () => {
  test("enforces 400 invalidId, 404 notFound, 403 notOwner, and admin-only raw HTML protection", async () => {
    const h = createHarness({
      user: { id: 3, role: "author" },
      seedSql: `
        ${DEFAULT_SEED}
        INSERT INTO entries (id, slug, type, status, author_id, listed, allow_raw_html, created_at, updated_at)
        VALUES (2, 'raw-doc', 'page', 'draft', 3, 1, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
      `,
    });
    try {
      const bad = await h.put("abc", basePayload());
      expect(bad.status).toBe(400);
      expect(bad.json.messageKey).toBe("entries.invalidId");

      const missing = await h.put(999, basePayload());
      expect(missing.status).toBe(404);
      expect(missing.json.messageKey).toBe("entries.notFound");

      const notOwner = await h.put(1, basePayload());
      expect(notOwner.status).toBe(403);
      expect(notOwner.json.messageKey).toBe("entries.notOwner");

      const existingRaw = await h.put(
        2,
        basePayload({ slug: "raw-doc", type: "page", status: "draft" }),
      );
      expect(existingRaw.status).toBe(403);
      expect(existingRaw.json.messageKey).toBe("entries.rawHtmlAdminOnly");
    } finally {
      h.close();
    }

    const authorEnable = createHarness({
      user: { id: 2, role: "author" },
      seedSql: DEFAULT_SEED,
    });
    try {
      const res = await authorEnable.put(1, basePayload({ allowRawHtml: true }));
      expect(res.status).toBe(403);
      expect(res.json.messageKey).toBe("entries.rawHtmlAdminOnly");
    } finally {
      authorEnable.close();
    }
  });

  test("resolves blank slug fallbacks and reports 409 conflict on duplicate slug", async () => {
    const h = createHarness({
      seedSql: `
        ${DEFAULT_SEED}
        INSERT INTO entries (id, slug, type, status, author_id, listed, created_at, updated_at)
        VALUES (2, '1', 'post', 'draft', 1, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
      `,
    });
    try {
      const conflict = await h.put(1, basePayload({ slug: " 1 " }));
      expect(conflict.status).toBe(409);
      expect(conflict.json.messageKey).toBe("entries.slugExists");
      expect(conflict.json.params).toEqual({ slug: "1" });

      const blankTaken = await h.put(1, basePayload({ slug: "   " }));
      expect(blankTaken.status).toBe(200);
      expect(blankTaken.json.slug).toBe("post-1");

      const blankOwn = await h.put(2, basePayload({ slug: "", status: "draft" }));
      expect(blankOwn.status).toBe(200);
      expect(blankOwn.json.slug).toBe("2");
    } finally {
      h.close();
    }
  });

  test("handles password set, clear, and passwordHint coupling accurately", async () => {
    const h = createHarness({ seedSql: DEFAULT_SEED });
    try {
      // Setting passwordHint when entry has no password forces hint to null.
      const hintNoPwd = await h.put(1, basePayload({ passwordHint: "  ignored  " }));
      expect(hintNoPwd.status).toBe(200);
      expect(h.entryRow(1)?.password_hash).toBeNull();
      expect(h.entryRow(1)?.password_hint).toBeNull();

      // Setting password hashes it and persists trimmed hint.
      const setPwd = await h.put(
        1,
        basePayload({ password: "secret!", passwordHint: "  first pet  " }),
      );
      expect(setPwd.status).toBe(200);
      const storedHash = String(h.entryRow(1)?.password_hash ?? "");
      expect(storedHash).not.toBe("secret!");
      expect(await verifyEntryPassword("secret!", storedHash)).toBe(true);
      expect(h.entryRow(1)?.password_hint).toBe("first pet");

      // Updating hint only preserves existing hash.
      const updateHint = await h.put(1, basePayload({ passwordHint: "  second clue " }));
      expect(updateHint.status).toBe(200);
      expect(h.entryRow(1)?.password_hash).toBe(storedHash);
      expect(h.entryRow(1)?.password_hint).toBe("second clue");

      // Clearing password with empty string clears both hash and hint.
      const clearPwd = await h.put(1, basePayload({ password: "" }));
      expect(clearPwd.status).toBe(200);
      expect(h.entryRow(1)?.password_hash).toBeNull();
      expect(h.entryRow(1)?.password_hint).toBeNull();

      // Set again and clear with null.
      await h.put(1, basePayload({ password: "again", passwordHint: "h" }));
      await h.put(1, basePayload({ password: null }));
      expect(h.entryRow(1)?.password_hash).toBeNull();
      expect(h.entryRow(1)?.password_hint).toBeNull();
    } finally {
      h.close();
    }
  });

  test("handles pinned_at fallback, allow_raw_html missing-column error, and published_at transitions", async () => {
    const noPinned = createHarness({
      seedSql: `
        INSERT INTO entries (id, slug, type, status, author_id, pinned, listed, published_at, created_at, updated_at)
        VALUES (1, 'hello', 'post', 'draft', 1, 0, 1, NULL, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
      `,
      dropColumns: { entries: ["pinned_at"] },
    });
    try {
      const res = await noPinned.put(1, basePayload({ pinned: true, status: "published" }));
      expect(res.status).toBe(200);
      expect(noPinned.entryRow(1)?.pinned).toBe(1);
      expect(typeof noPinned.entryRow(1)?.published_at).toBe("string");
      expect(res.json.cacheEpoch).toBe(6);
      expect(noPinned.events.some((e) => e.name === "entry:after-publish")).toBe(true);
    } finally {
      noPinned.close();
    }

    const noRawCol = createHarness({
      seedSql: `
        INSERT INTO entries (id, slug, type, status, author_id, pinned, listed, created_at, updated_at)
        VALUES (1, 'hello', 'post', 'draft', 1, 0, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
      `,
      dropColumns: { entries: ["allow_raw_html"] },
    });
    try {
      const unchanged = await noRawCol.put(1, basePayload({ status: "draft" }));
      expect(unchanged.status).toBe(200);
      expect(unchanged.json.cacheEpoch).toBeUndefined();

      const toggled = await noRawCol.put(1, basePayload({ status: "draft", allowRawHtml: true }));
      expect(toggled.status).toBe(400);
      expect(toggled.json.messageKey).toBe("entries.rawHtmlMigrationRequired");
    } finally {
      noRawCol.close();
    }
  });

  test("diffs translations accurately: no-op, metadata-only, body-only defer-mirror, insert, and locale removal", async () => {
    const h = createHarness({ seedSql: DEFAULT_SEED });
    try {
      // Pure no-op: no compile task, skipFtsSync = true, no defer-mirror header.
      const noop = await h.put(1, basePayload());
      expect(noop.status).toBe(200);
      expect(h.queue?.messages.length).toBe(0);
      expect(noop.deferMirror).toBeNull();
      const afterNoop = h.events.findLast((e) => e.name === "entry:after-update");
      expect(afterNoop?.payload.skipFtsSync).toBe(true);

      // Metadata-only edit (title changed, body unchanged): preserves rendered_html, no compile task, skipFtsSync = false.
      const meta = await h.put(
        1,
        basePayload({
          translations: [
            { locale: "en", title: "New Title", summary: "Sum", contentMd: "Body text" },
          ],
        }),
      );
      expect(meta.status).toBe(200);
      expect(h.queue?.messages.length).toBe(0);
      expect(h.translationRows(1)[0]?.rendered_html).toBe("<p>Body text</p>");
      expect(h.translationRows(1)[0]?.render_version).toBe(RENDER_VERSION);
      expect(h.events.findLast((e) => e.name === "entry:after-update")?.payload.skipFtsSync).toBe(
        false,
      );

      // Body-only edit: enqueues compile task, sets X-Rin-Task-Defer-Mirror: 1, resets render_version=0, keeps prev rendered_html.
      const bodyOnly = await h.put(
        1,
        basePayload({
          translations: [
            { locale: "en", title: "New Title", summary: "Sum", contentMd: "Updated body" },
          ],
        }),
      );
      expect(bodyOnly.status).toBe(200);
      expect(bodyOnly.deferMirror).toBe("1");
      expect(h.queue?.messages.length).toBe(1);
      expect(h.translationRows(1)[0]?.render_version).toBe(0);
      expect(h.translationRows(1)[0]?.rendered_html).toBe("<p>Body text</p>");
      expect(h.events.findLast((e) => e.name === "entry:after-update")?.payload.skipFtsSync).toBe(
        false,
      );

      // Body-only edit WITH pluginMeta does NOT defer mirror.
      const withPluginMeta = await h.put(
        1,
        basePayload({
          pluginMeta: { badge: "hot" },
          translations: [
            { locale: "en", title: "New Title", summary: "Sum", contentMd: "Third body" },
          ],
        }),
      );
      expect(withPluginMeta.status).toBe(200);
      expect(withPluginMeta.deferMirror).toBeNull();

      // Add zh-CN locale and remove en locale.
      const replaceLocale = await h.put(
        1,
        basePayload({
          translations: [{ locale: "zh-CN", title: "你好", summary: "摘要", contentMd: "正文" }],
        }),
      );
      expect(replaceLocale.status).toBe(200);
      const rows = h.translationRows(1);
      expect(rows.map((r) => r.locale)).toEqual(["zh-CN"]);
      expect(rows[0]?.render_mode).toBe("edge-fallback");
      expect(rows[0]?.render_version).toBe(0);
      expect(replaceLocale.deferMirror).toBeNull();
    } finally {
      h.close();
    }
  });

  test("continues when entry:before-update throws, executes write-batch statements, and requires TASK_QUEUE on recompile", async () => {
    const consoleErr = console.error;
    console.error = () => {};
    const h = createHarness({
      seedSql: DEFAULT_SEED,
      beforeUpdateThrows: true,
      hasQueue: false,
    });
    try {
      // Unchanged content works even without TASK_QUEUE and survives before-update hook throw.
      const ok = await h.put(1, basePayload());
      expect(ok.status).toBe(200);
      expect(h.settingValue("plugin.hook.ran")).toBe("1");

      // Changing content without TASK_QUEUE fails loudly.
      const fail = await h.put(
        1,
        basePayload({
          translations: [{ locale: "en", title: "Hello", summary: "Sum", contentMd: "Changed!" }],
        }),
      );
      expect(fail.status).toBeGreaterThanOrEqual(400);
    } finally {
      console.error = consoleErr;
      h.close();
    }
  });

  test("preserves pinned_at when staying pinned, sets nowIso when newly pinned, and clears on unpin", async () => {
    const h = createHarness({
      seedSql: `${DEFAULT_SEED}
        UPDATE entries SET pinned = 1, pinned_at = '2025-06-01T00:00:00.000Z' WHERE id = 1;`,
    });
    try {
      const stayPinned = await h.put(1, basePayload({ pinned: true }));
      expect(stayPinned.status).toBe(200);
      expect(h.entryRow(1)?.pinned).toBe(1);
      expect(h.entryRow(1)?.pinned_at).toBe("2025-06-01T00:00:00.000Z");

      const unpin = await h.put(1, basePayload({ pinned: false }));
      expect(unpin.status).toBe(200);
      expect(h.entryRow(1)?.pinned).toBe(0);
      expect(h.entryRow(1)?.pinned_at).toBeNull();

      const repin = await h.put(1, basePayload({ pinned: true }));
      expect(repin.status).toBe(200);
      const repinnedRow = h.entryRow(1);
      expect(repinnedRow?.pinned).toBe(1);
      expect(typeof repinnedRow?.pinned_at).toBe("string");
      expect(repinnedRow?.pinned_at).not.toBe("2025-06-01T00:00:00.000Z");
      expect(repinnedRow?.pinned_at).toBe(repinnedRow?.updated_at);

      h.sqlite.exec("UPDATE entries SET pinned_at = NULL WHERE id = 1");
      const fillMissingPinnedAt = await h.put(1, basePayload({ pinned: true }));
      expect(fillMissingPinnedAt.status).toBe(200);
      expect(h.entryRow(1)?.pinned_at).toBe(h.entryRow(1)?.updated_at);
      expect(typeof h.entryRow(1)?.pinned_at).toBe("string");
    } finally {
      h.close();
    }
  });

  test("recompiles when allowRawHtml toggles even with matching contentMd and renderedHtml, and admin can toggle it", async () => {
    const h = createHarness({ seedSql: DEFAULT_SEED });
    try {
      expect(h.entryRow(1)?.allow_raw_html).toBe(0);

      const enable = await h.put(
        1,
        basePayload({
          allowRawHtml: true,
          translations: [
            {
              locale: "en",
              title: "Hello",
              summary: "Sum",
              contentMd: "Body text",
              renderedHtml: "<p>Body text</p>",
            },
          ],
        }),
      );
      expect(enable.status).toBe(200);
      expect(h.entryRow(1)?.allow_raw_html).toBe(1);
      expect(h.queue?.messages.length).toBe(1);
      expect(h.translationRows(1)[0]?.render_version).toBe(0);

      h.sqlite.exec(
        `UPDATE entry_translations SET render_version = ${RENDER_VERSION} WHERE entry_id = 1`,
      );
      const disable = await h.put(
        1,
        basePayload({
          allowRawHtml: false,
          translations: [
            {
              locale: "en",
              title: "Hello",
              summary: "Sum",
              contentMd: "Body text",
              renderedHtml: "<p>Body text</p>",
            },
          ],
        }),
      );
      expect(disable.status).toBe(200);
      expect(disable.deferMirror).toBe("1");
      expect(h.entryRow(1)?.allow_raw_html).toBe(0);
      expect(h.queue?.messages.length).toBe(2);
      expect(h.translationRows(1)[0]?.render_version).toBe(0);
      expect(h.translationRows(1)[0]?.rendered_html).toBe("");
      expect(h.translationRows(1)[0]?.toc_json).toBe("[]");
      expect(h.translationRows(1)[0]?.plain_text).toBe("");

      // Disabling allowRawHtml alongside a body-only edit also clears cached output and defers mirror.
      h.sqlite.exec(
        `UPDATE entries SET allow_raw_html = 1 WHERE id = 1;
         UPDATE entry_translations SET rendered_html = '<script>x</script>', toc_json = '[{"id":"a"}]', plain_text = 'old', render_version = ${RENDER_VERSION} WHERE entry_id = 1;`,
      );
      const disableWithBody = await h.put(
        1,
        basePayload({
          allowRawHtml: false,
          translations: [
            {
              locale: "en",
              title: "Hello",
              summary: "Sum",
              contentMd: "Sanitized body text",
            },
          ],
        }),
      );
      expect(disableWithBody.status).toBe(200);
      expect(disableWithBody.deferMirror).toBe("1");
      expect(h.translationRows(1)[0]?.rendered_html).toBe("");
      expect(h.translationRows(1)[0]?.toc_json).toBe("[]");
      expect(h.translationRows(1)[0]?.plain_text).toBe("");

      h.sqlite.exec(
        `UPDATE entry_translations SET render_version = ${RENDER_VERSION} WHERE entry_id = 1`,
      );
      const reEnable = await h.put(1, basePayload({ allowRawHtml: true }));
      expect(reEnable.status).toBe(200);
      expect(reEnable.deferMirror).toBe("1");
      expect(h.queue?.messages.length).toBe(4);

      h.sqlite.exec(
        `UPDATE entry_translations SET render_version = ${RENDER_VERSION}, rendered_html = '<p>Body text</p>' WHERE entry_id = 1`,
      );
      const keepEnabledUnchanged = await h.put(1, basePayload({ allowRawHtml: true }));
      expect(keepEnabledUnchanged.status).toBe(200);
      expect(h.queue?.messages.length).toBe(4);
    } finally {
      h.close();
    }
  });

  test("recompiles when stored render_version < RENDER_VERSION even if contentMd and renderedHtml are unchanged", async () => {
    const h = createHarness({
      seedSql: `${DEFAULT_SEED}
        UPDATE entry_translations SET render_version = ${RENDER_VERSION - 1} WHERE entry_id = 1;`,
    });
    try {
      const res = await h.put(
        1,
        basePayload({
          translations: [
            {
              locale: "en",
              title: "Hello",
              summary: "Sum",
              contentMd: "Body text",
              renderedHtml: "<p>Body text</p>",
            },
          ],
        }),
      );
      expect(res.status).toBe(200);
      expect(h.queue?.messages.length).toBe(1);
      expect(h.translationRows(1)[0]?.render_version).toBe(0);
    } finally {
      h.close();
    }
  });

  test("treats empty contentMd with empty rendered_html as unchanged (no compile task)", async () => {
    const h = createHarness({
      seedSql: `${DEFAULT_SEED}
        UPDATE entry_translations SET content_md = '', rendered_html = '', plain_text = '' WHERE entry_id = 1;`,
    });
    try {
      const res = await h.put(
        1,
        basePayload({
          translations: [{ locale: "en", title: "Hello", summary: "Sum", contentMd: "" }],
        }),
      );
      expect(res.status).toBe(200);
      expect(h.queue?.messages.length).toBe(0);
      expect(h.translationRows(1)[0]?.render_version).toBe(RENDER_VERSION);
      expect(h.translationRows(1)[0]?.rendered_html).toBe("");
    } finally {
      h.close();
    }
  });

  test("keeps translation unchanged when incoming renderedHtml matches prev and recompiles when it differs", async () => {
    const h = createHarness({ seedSql: DEFAULT_SEED });
    try {
      const matching = await h.put(
        1,
        basePayload({
          translations: [
            {
              locale: "en",
              title: "Hello",
              summary: "Sum",
              contentMd: "Body text",
              renderedHtml: "<p>Body text</p>",
            },
          ],
        }),
      );
      expect(matching.status).toBe(200);
      expect(h.queue?.messages.length).toBe(0);
      expect(h.translationRows(1)[0]?.render_version).toBe(RENDER_VERSION);

      const differing = await h.put(
        1,
        basePayload({
          translations: [
            {
              locale: "en",
              title: "Hello",
              summary: "Sum",
              contentMd: "Body text",
              renderedHtml: "<p>Custom html</p>",
            },
          ],
        }),
      );
      expect(differing.status).toBe(200);
      expect(h.queue?.messages.length).toBe(1);
      expect(h.translationRows(1)[0]?.render_version).toBe(0);
    } finally {
      h.close();
    }
  });

  test("sort_order change marks list meta changed so body+sort_order edit does NOT defer mirror", async () => {
    const h = createHarness({
      seedSql: `${DEFAULT_SEED}
        INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, render_version, render_mode, plain_text, sort_order, updated_at)
        VALUES (1, 'zh-CN', '中文标题', '摘要', '中文正文', '<p>中文正文</p>', ${RENDER_VERSION}, 'worker', '中文正文', 1, '2026-01-01T00:00:00.000Z');`,
    });
    try {
      const bodyOnly = await h.put(
        1,
        basePayload({
          translations: [
            { locale: "en", title: "Hello", summary: "Sum", contentMd: "Body text edited" },
            { locale: "zh-CN", title: "中文标题", summary: "摘要", contentMd: "中文正文" },
          ],
        }),
      );
      expect(bodyOnly.status).toBe(200);
      expect(bodyOnly.deferMirror).toBe("1");

      const reordered = await h.put(
        1,
        basePayload({
          translations: [
            { locale: "zh-CN", title: "中文标题", summary: "摘要", contentMd: "中文正文" },
            { locale: "en", title: "Hello", summary: "Sum", contentMd: "Body text edited again" },
          ],
        }),
      );
      expect(reordered.status).toBe(200);
      expect(h.queue?.messages.length).toBe(2);
      expect(reordered.deferMirror).toBeNull();
    } finally {
      h.close();
    }
  });

  test("categoryId change prevents defer-mirror on body-only edit while unchanged categoryId preserves it", async () => {
    const h = createHarness({
      seedSql: `${DEFAULT_SEED}
        UPDATE entries SET category_id = 1 WHERE id = 1;`,
    });
    try {
      const changedCategory = await h.put(
        1,
        basePayload({
          categoryId: 2,
          translations: [{ locale: "en", title: "Hello", summary: "Sum", contentMd: "Body v2" }],
        }),
      );
      expect(changedCategory.status).toBe(200);
      expect(h.queue?.messages.length).toBe(1);
      expect(changedCategory.deferMirror).toBeNull();

      const sameCategory = await h.put(
        1,
        basePayload({
          categoryId: 1,
          translations: [{ locale: "en", title: "Hello", summary: "Sum", contentMd: "Body v3" }],
        }),
      );
      expect(sameCategory.status).toBe(200);
      expect(sameCategory.deferMirror).toBe("1");

      const omittedCategory = await h.put(
        1,
        basePayload({
          translations: [{ locale: "en", title: "Hello", summary: "Sum", contentMd: "Body v4" }],
        }),
      );
      expect(omittedCategory.status).toBe(200);
      expect(omittedCategory.deferMirror).toBe("1");
    } finally {
      h.close();
    }
  });

  test("published -> draft bumps cacheEpoch, does NOT emit entry:after-publish, and sets skipFtsSync = false", async () => {
    const h = createHarness({
      seedSql: `${DEFAULT_SEED}
        INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at)
        VALUES ('cache.epoch', '5', 1, '2026-01-01T00:00:00.000Z');`,
    });
    try {
      const res = await h.put(1, basePayload({ status: "draft" }));
      expect(res.status).toBe(200);
      expect(res.json.cacheEpoch).toBe(6);
      expect(h.settingValue("cache.epoch")).toBe("6");
      expect(h.entryRow(1)?.status).toBe("draft");
      expect(h.events.some((e) => e.name === "entry:after-publish")).toBe(false);
      expect(h.events.findLast((e) => e.name === "entry:after-update")?.payload.skipFtsSync).toBe(
        false,
      );
    } finally {
      h.close();
    }
  });

  test("draft -> draft body/metadata edits do NOT bump cacheEpoch and set skipFtsSync = true", async () => {
    const h = createHarness({
      seedSql: `${DEFAULT_SEED}
        UPDATE entries SET status = 'draft' WHERE id = 1;
        INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at)
        VALUES ('cache.epoch', '5', 1, '2026-01-01T00:00:00.000Z');`,
    });
    try {
      const bodyEdit = await h.put(
        1,
        basePayload({
          status: "draft",
          translations: [
            { locale: "en", title: "Hello", summary: "Sum", contentMd: "Draft body v2" },
          ],
        }),
      );
      expect(bodyEdit.status).toBe(200);
      expect(bodyEdit.json.cacheEpoch).toBeUndefined();
      expect(h.settingValue("cache.epoch")).toBe("5");
      expect(h.events.some((e) => e.name === "entry:after-publish")).toBe(false);
      expect(h.events.findLast((e) => e.name === "entry:after-update")?.payload.skipFtsSync).toBe(
        true,
      );

      const metaEdit = await h.put(
        1,
        basePayload({
          status: "draft",
          translations: [
            { locale: "en", title: "Draft new title", summary: "Sum", contentMd: "Draft body v2" },
          ],
        }),
      );
      expect(metaEdit.status).toBe(200);
      expect(metaEdit.json.cacheEpoch).toBeUndefined();
      expect(h.settingValue("cache.epoch")).toBe("5");
      expect(h.events.findLast((e) => e.name === "entry:after-update")?.payload.skipFtsSync).toBe(
        true,
      );
    } finally {
      h.close();
    }
  });

  test("admin editing another user's entry succeeds with 200", async () => {
    const h = createHarness({
      user: { id: 1, role: "admin" },
      seedSql: DEFAULT_SEED,
    });
    try {
      expect(h.entryRow(1)?.author_id).toBe(2);
      const res = await h.put(1, basePayload({ slug: "admin-edit" }));
      expect(res.status).toBe(200);
      expect(res.json.slug).toBe("admin-edit");
      expect(h.entryRow(1)?.slug).toBe("admin-edit");
      expect(h.entryRow(1)?.author_id).toBe(2);
    } finally {
      h.close();
    }
  });

  test("response previousType reflects stored type when changing post -> page -> post", async () => {
    const h = createHarness({ seedSql: DEFAULT_SEED });
    try {
      const toPage = await h.put(1, basePayload({ type: "page" }));
      expect(toPage.status).toBe(200);
      expect(toPage.json.type).toBe("page");
      expect(toPage.json.previousType).toBe("post");
      expect(h.entryRow(1)?.type).toBe("page");

      const backToPost = await h.put(1, basePayload({ type: "post" }));
      expect(backToPost.status).toBe(200);
      expect(backToPost.json.type).toBe("post");
      expect(backToPost.json.previousType).toBe("page");
    } finally {
      h.close();
    }
  });

  test("enforces schema rejection with zero DB mutation and allows author to update own ordinary entry", async () => {
    const h = createHarness({
      user: { id: 2, role: "author" },
      seedSql: DEFAULT_SEED,
    });
    try {
      const invalid = await h.put(1, basePayload({ translations: [] }));
      expect(invalid.status).toBe(400);
      expect(h.queue?.messages.length).toBe(0);
      expect(h.entryRow(1)?.slug).toBe("hello");

      const ownOk = await h.put(1, basePayload({ slug: "hello-updated" }));
      expect(ownOk.status).toBe(200);
      expect(h.entryRow(1)?.slug).toBe("hello-updated");
    } finally {
      h.close();
    }
  });

  test("aiSummary omitted preserves prev, empty string clears to null, padded string trims", async () => {
    const h = createHarness({
      seedSql: `${DEFAULT_SEED}
        UPDATE entry_translations SET ai_summary = 'Existing AI summary' WHERE entry_id = 1;`,
    });
    try {
      const omitted = await h.put(1, basePayload());
      expect(omitted.status).toBe(200);
      expect(h.translationRows(1)[0]?.ai_summary).toBe("Existing AI summary");

      const padded = await h.put(
        1,
        basePayload({
          translations: [
            {
              locale: "en",
              title: "Hello",
              summary: "Sum",
              contentMd: "Body text",
              aiSummary: "  Fresh AI summary  ",
            },
          ],
        }),
      );
      expect(padded.status).toBe(200);
      expect(h.translationRows(1)[0]?.ai_summary).toBe("Fresh AI summary");
      expect(h.queue?.messages.length).toBe(0);

      const cleared = await h.put(
        1,
        basePayload({
          translations: [
            { locale: "en", title: "Hello", summary: "Sum", contentMd: "Body text", aiSummary: "" },
          ],
        }),
      );
      expect(cleared.status).toBe(200);
      expect(h.translationRows(1)[0]?.ai_summary).toBeNull();

      await h.put(
        1,
        basePayload({
          translations: [
            {
              locale: "en",
              title: "Hello",
              summary: "Sum",
              contentMd: "Body text",
              aiSummary: "Again",
            },
          ],
        }),
      );
      const whitespaceOnly = await h.put(
        1,
        basePayload({
          translations: [
            {
              locale: "en",
              title: "Hello",
              summary: "Sum",
              contentMd: "Body text",
              aiSummary: "   ",
            },
          ],
        }),
      );
      expect(whitespaceOnly.status).toBe(200);
      expect(h.translationRows(1)[0]?.ai_summary).toBeNull();
    } finally {
      h.close();
    }
  });
});
