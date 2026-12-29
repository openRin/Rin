import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { FastBatchContributor } from "@openrin/blog-core";
import { BLOG_SETTING_KEYS } from "@openrin/blog-core/contracts";
import { Router } from "@openrin/contracts/router";
import type { RinEnv, ServerEnv } from "@openrin/server";
import { handleAppError } from "@openrin/server/errors";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { createStaleRendersRouter } from "../server/entries-stale-renders.ts";
import { createPublicEntriesRoutes } from "../server/routes-public.ts";
import { entriesServerPlugin } from "../server.ts";

function setupDb() {
  const sqlite = new Database(":memory:");
  for (const file of [
    "../../../../migrations/0000_init.sql",
    "../../../../migrations/0001_moment_translations.sql",
    "../../../../migrations/0002_entry_translation_order.sql",
    "../../../../migrations/0003_analytics_timeseries.sql",
    "../../../../migrations/0004_default_show_untranslated.sql",
    "../../../../migrations/0005_media_variants.sql",
    "../../../../migrations/0011_entry_password.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, file), "utf8"));
  }
  const now = new Date().toISOString();
  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', 'hash', 'admin', 'active', ?, ?)",
    )
    .run(now, now);
  sqlite
    .prepare(
      "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES ('cache.epoch', '1', 0, ?)",
    )
    .run(now);
  const d1 = createSqliteD1Mock(sqlite) as unknown as D1Database;
  return { sqlite, d1, now };
}

describe("public entry lookup, afterBatch isolation, and stale-render provenance", () => {
  test("GET /:slug and POST /:slug/unlock prefer e.id under /post/:id and isolate missing-table afterBatch", async () => {
    const { sqlite, d1, now } = setupDb();
    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, author_id, listed, published_at, created_at, updated_at) VALUES (5, 'real-five', 'post', 'published', 1, 1, ?, ?, ?), (9, '5', 'post', 'published', 1, 1, ?, ?, ?)",
      )
      .run(now, now, now, now, now, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text, sort_order, updated_at) VALUES (5, 'en', 'Post ID 5', 'Real five', 'Body', '<p><img src=\"/img.png\" /></p>', 'Body', 0, ?), (9, 'en', 'Slug 5', 'Numeric slug', 'Body', '<p><img src=\"/img2.png\" /></p>', 'Body', 0, ?)",
      )
      .run(now, now);
    sqlite
      .prepare(
        "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 1, ?)",
      )
      .run(
        BLOG_SETTING_KEYS.ENTRIES_CONFIG,
        JSON.stringify({ postPermalinkFormat: "/post/:id" }),
        now,
      );

    const contributors: FastBatchContributor[] = [
      {
        afterBatch: async () => {
          throw new Error("D1_ERROR: no such table: media_variants");
        },
      },
    ];
    const pluginHost = {
      kernel: {
        events: {
          waterfall: async () => contributors,
        },
      },
    };
    const app = new Router<ServerEnv>();
    app.onError(handleAppError);
    app.use("*", async (c, next) => {
      c.set("rawDb", d1);
      c.set("db", d1 as never);
      c.set("pluginHost", pluginHost as never);
      await next();
    });
    app.route("/v1/entries", createPublicEntriesRoutes());

    const origWarn = console.warn;
    console.warn = () => {};
    try {
      const getRes = await app.fetch(
        new Request("https://rin.example/v1/entries/5?locale=en"),
        { DB: d1 } as never,
        { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
      );
      expect(getRes.status).toBe(200);
      const getBody = (await getRes.json()) as { id: number; title: string };
      expect(getBody.id).toBe(5);
      expect(getBody.title).toBe("Post ID 5");

      const unlockRes = await app.fetch(
        new Request("https://rin.example/v1/entries/5/unlock?locale=en", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        }),
        { DB: d1 } as never,
        { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
      );
      expect(unlockRes.status).toBe(200);
      const unlockBody = (await unlockRes.json()) as { ok: boolean; summary: string };
      expect(unlockBody.ok).toBe(true);
      expect(unlockBody.summary).toBe("Real five");
    } finally {
      console.warn = origWarn;
    }
  });

  test("POST /rerender contains writeProvenance for drafts and unlisted published entries", async () => {
    const runCase = async (status: string, listed: number) => {
      const { sqlite, d1, now } = setupDb();
      sqlite
        .prepare(
          "INSERT INTO entries (id, slug, type, status, author_id, listed, published_at, created_at, updated_at) VALUES (3, 'stale-one', 'post', ?, 1, ?, ?, ?, ?)",
        )
        .run(status, listed, status === "published" ? now : null, now, now);
      sqlite
        .prepare(
          "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text, render_version, sort_order, updated_at) VALUES (3, 'en', 'Stale', '', 'Hello', '<p>old</p>', 'Hello', 0, 0, ?)",
        )
        .run(now);
      const tracker = { mutatedTags: new Set<string>(), structuralTables: new Set<string>() };
      const trackedDb = {
        prepare: (sqlText: string) => d1.prepare(sqlText),
        async batch(stmts: D1PreparedStatement[]) {
          tracker.mutatedTags.add("entry:3");
          tracker.mutatedTags.add("entries:list");
          tracker.mutatedTags.add("tags:list");
          tracker.mutatedTags.add("table:entry_translations");
          tracker.structuralTables.add("entry_translations");
          return d1.batch(stmts);
        },
      } as unknown as D1Database;
      const app = new Router<ServerEnv>();
      app.onError(handleAppError);
      app.use("*", async (c, next) => {
        c.set("db", trackedDb as never);
        c.set("rawDb", d1);
        c.set("user", { id: 1, role: "admin", status: "active" } as never);
        c.set("writeProvenance", tracker as never);
        await next();
      });
      app.route("/v1/admin/entries/stale-renders", createStaleRendersRouter());
      const res = await app.fetch(
        new Request("https://rin.example/v1/admin/entries/stale-renders/rerender", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ batchSize: 10 }),
        }),
        { DB: d1 } as never,
        { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
      );
      expect(res.status).toBe(200);
      return tracker;
    };

    const draft = await runCase("draft", 1);
    expect([...draft.mutatedTags]).toEqual([]);
    expect([...draft.structuralTables]).toEqual([]);

    const unlisted = await runCase("published", 0);
    expect(unlisted.mutatedTags.has("entry:3")).toBe(true);
    expect(unlisted.mutatedTags.has("entries:list")).toBe(false);
    expect(unlisted.mutatedTags.has("table:entry_translations")).toBe(false);

    const listed = await runCase("published", 1);
    expect(listed.mutatedTags.has("entry:3")).toBe(true);
    expect(listed.mutatedTags.has("entries:list")).toBe(true);
  });

  test("ai-translate-entry queue task passes cacheScope none for draft entries", async () => {
    const handlers = new Map<
      string,
      (data: Record<string, unknown>, qCtx: Record<string, unknown>) => Promise<void>
    >();
    const fakeCtx = {
      require: (name: string) =>
        name === "queue"
          ? {
              register: (
                type: string,
                fn: (data: Record<string, unknown>, qCtx: Record<string, unknown>) => Promise<void>,
              ) => {
                handlers.set(type, fn);
                return () => {};
              },
            }
          : { lazy: () => () => {}, use: () => () => {} },
      inject: (deps: string[], fn: (subCtx: unknown) => void) => {
        if (deps.includes("queue")) fn(fakeCtx);
      },
      on: () => () => {},
      onDispose: () => {},
      provide: () => () => {},
      emit: { parallel: async () => {} },
    };
    entriesServerPlugin.apply(fakeCtx as never, {});
    const handler = handlers.get("ai-translate-entry")!;
    expect(handler).toBeDefined();

    const { sqlite, d1, now } = setupDb();
    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, author_id, listed, published_at, created_at, updated_at) VALUES (2, 'draft-tr', 'post', 'draft', 1, 1, NULL, ?, ?)",
      )
      .run(now, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text, sort_order, updated_at) VALUES (2, 'en', 'Draft', 'Sum', '# Draft', '<h1>Draft</h1>', 'Draft', 0, ?)",
      )
      .run(now);
    const advances: Array<{ status: string; detail?: Record<string, unknown> }> = [];
    const env = {
      AI: {
        async run() {
          return {
            response: JSON.stringify({ title: "草稿", summary: "摘要", contentMd: "# 草稿" }),
          };
        },
      },
    } as unknown as RinEnv;
    await handler(
      { entryId: 2, targetLocale: "zh-CN" },
      {
        db: d1,
        env,
        isFinalAttempt: true,
        job: {
          isCancelled: async () => false,
          advance: async (status: string, detail?: Record<string, unknown>) => {
            advances.push({ status, detail });
          },
        },
      },
    );
    expect(advances).toEqual([{ status: "completed", detail: { cacheScope: "none" } }]);
  });
});
