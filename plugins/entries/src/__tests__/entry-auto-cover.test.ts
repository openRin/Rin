import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
  BLOG_SETTING_KEYS,
  getAutoCoverFromContentFromSite,
  normalizeAutoCoverFromContent,
} from "@openrin/blog-core/contracts";
import { Router } from "@openrin/contracts/router";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import { RENDER_VERSION } from "@openrin/markdown/text";
import type { ServerEnv } from "@openrin/server";
import { AppError } from "@openrin/server/errors";
import { BUNDLED_PLUGIN_MIGRATIONS } from "../../../../.rin/generated/plugin-migrations.ts";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { createMockTaskQueue } from "../../../../tests/server/test-plugins.ts";
import { registerEntryCreateRoute } from "../server/entries-create.ts";
import { registerEntryUpdateRoute } from "../server/entries-update.ts";
import { extractFirstCoverImage } from "../server/entry-meta.ts";
import { entriesSettingsSection } from "../server.ts";

function createHarness(opts: { autoCover?: boolean; seedSql?: string } = {}) {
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
  if (opts.autoCover !== undefined) {
    sqlite
      .prepare(
        "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 1, ?)",
      )
      .run(
        BLOG_SETTING_KEYS.ENTRIES_CONFIG,
        JSON.stringify({
          postPermalinkFormat: "/post/:slug",
          autoCoverFromContent: opts.autoCover,
        }),
        now,
      );
  }
  if (opts.seedSql) sqlite.exec(opts.seedSql);

  const baseDb = createSqliteD1Mock(sqlite);
  let prepareCalls = 0;
  const db = new Proxy(baseDb, {
    get(target, prop, receiver) {
      if (prop === "prepare") {
        return (...args: Parameters<D1Database["prepare"]>) => {
          prepareCalls += 1;
          return target.prepare(...args);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  const writeBatchBodies: Array<Record<string, unknown>> = [];
  const pluginHost = {
    kernel: {
      events: {
        async serial(name: string, payload: Record<string, unknown>) {
          if (name === "entry:write-batch") {
            writeBatchBodies.push(payload.body as Record<string, unknown>);
          }
        },
        async parallel() {},
      },
    },
  };
  const queue = createMockTaskQueue();
  const app = new Router<ServerEnv>();
  app.use("*", async (c, next) => {
    c.set("user", { id: 1, role: "admin" } as never);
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
    writeBatchBodies,
    prepareCalls: () => prepareCalls,
    resetPrepareCalls: () => {
      prepareCalls = 0;
    },
    entryRow: (id: number) =>
      sqlite.prepare("SELECT * FROM entries WHERE id = ?").get(id) as Record<
        string,
        unknown
      > | null,
    close: () => sqlite.close(),
  };
}

function makePayload(overrides: Record<string, unknown> = {}) {
  return {
    slug: "auto-cover-post",
    type: "post",
    status: "published",
    pinned: false,
    listed: true,
    coverImage: null,
    translations: [
      {
        locale: "en",
        title: "Auto Cover Post",
        summary: "",
        contentMd: "Intro ![hero](https://cdn.example/hero.webp)\n\n![second](/img/2.png)",
      },
    ],
    ...overrides,
  };
}

describe("auto cover config & extraction helpers", () => {
  test("defaults to false and round-trips through entriesSettingsSection", () => {
    expect(normalizeAutoCoverFromContent(undefined)).toBe(false);
    expect(normalizeAutoCoverFromContent("true")).toBe(false);
    expect(normalizeAutoCoverFromContent(true)).toBe(true);
    expect(getAutoCoverFromContentFromSite(undefined)).toBe(false);
    expect(
      getAutoCoverFromContentFromSite({
        publicSettings: {
          [BLOG_SETTING_KEYS.ENTRIES_CONFIG]: {
            postPermalinkFormat: "/post/:slug",
            autoCoverFromContent: true,
          },
        },
      }),
    ).toBe(true);

    const updates: Array<{ key: string; value: unknown; isPublic: boolean }> = [];
    entriesSettingsSection.write({
      input: { postPermalinkFormat: "/posts/:slug", autoCoverFromContent: true },
      env: {},
      reqUrl: "http://localhost/api/v1/admin/settings",
      updates,
      preserveSecrets: [],
    } as never);
    const written = updates.find((u) => u.key === BLOG_SETTING_KEYS.ENTRIES_CONFIG);
    expect(written).toBeDefined();
    expect(written!.value).toEqual({
      postPermalinkFormat: "/posts/:slug",
      autoCoverFromContent: true,
    });
    expect(written!.isPublic).toBe(true);
    const readBack = entriesSettingsSection.read({
      byKey: new Map([[BLOG_SETTING_KEYS.ENTRIES_CONFIG, JSON.stringify(written!.value)]]),
      env: {},
    });
    expect(readBack).toEqual({
      postPermalinkFormat: "/posts/:slug",
      autoCoverFromContent: true,
    });
  });

  test("extractFirstCoverImage skips unsafe and protocol-relative URLs", () => {
    const md = [
      "![bad](javascript:alert(1))",
      "![data](data:image/png;base64,AAAA)",
      "![proto-rel](//evil.example/a.png)",
      '<img src="//evil.example/b.png" alt="proto">',
      "![first-safe](/blob/uploads/first.webp)",
      "![second](https://cdn.example/second.webp)",
    ].join("\n");
    expect(extractFirstCoverImage([{ contentMd: md }])).toBe("/blob/uploads/first.webp");
    expect(extractFirstCoverImage([{ contentMd: "no images here" }])).toBeNull();
  });
});

describe("POST/PUT auto cover invariants", () => {
  test("keeps cover_image null when setting is unset or false", async () => {
    for (const autoCover of [undefined, false]) {
      const h = createHarness({ autoCover });
      try {
        const res = await h.send("POST", "/", makePayload());
        expect(res.status).toBe(201);
        expect(res.json.coverImage).toBeNull();
        expect(h.entryRow(Number(res.json.id))?.cover_image).toBeNull();
      } finally {
        h.close();
      }
    }
  });

  test("auto-fills first safe image on POST, forwards to entry:write-batch, and preserves explicit cover", async () => {
    const h = createHarness({ autoCover: true });
    try {
      const autoRes = await h.send(
        "POST",
        "/",
        makePayload({
          slug: "auto-filled",
          translations: [
            {
              locale: "en",
              title: "Auto Filled",
              summary: "",
              contentMd:
                '![bad](javascript:alert(1)) ![proto](//cdn.example/skip.png) <img src="https://cdn.example/safe-html.webp">',
            },
          ],
        }),
      );
      expect(autoRes.status).toBe(201);
      expect(autoRes.json.coverImage).toBe("https://cdn.example/safe-html.webp");
      expect(h.entryRow(Number(autoRes.json.id))?.cover_image).toBe(
        "https://cdn.example/safe-html.webp",
      );
      expect(h.writeBatchBodies.at(-1)?.coverImage).toBe("https://cdn.example/safe-html.webp");

      const explicitRes = await h.send(
        "POST",
        "/",
        makePayload({ slug: "explicit", coverImage: "https://cdn.example/custom.webp" }),
      );
      expect(explicitRes.status).toBe(201);
      expect(explicitRes.json.coverImage).toBe("https://cdn.example/custom.webp");
      expect(h.entryRow(Number(explicitRes.json.id))?.cover_image).toBe(
        "https://cdn.example/custom.webp",
      );
    } finally {
      h.close();
    }
  });

  test("PUT auto-fills when old cover_image is null, respects manual removal, and skips config query when explicit", async () => {
    const h = createHarness({
      autoCover: true,
      seedSql: `
        INSERT INTO entries (id, slug, type, status, author_id, cover_image, pinned, pinned_at, listed, allow_raw_html, published_at, created_at, updated_at)
        VALUES
          (1, 'no-cover', 'post', 'published', 1, NULL, 0, NULL, 1, 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
          (2, 'has-cover', 'post', 'published', 1, 'https://cdn.example/existing.webp', 0, NULL, 1, 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
        INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, render_version, render_mode, plain_text, sort_order, updated_at)
        VALUES
          (1, 'en', 'No Cover', '', 'Text only', '<p>Text only</p>', ${RENDER_VERSION}, 'worker', 'Text only', 0, '2026-01-01T00:00:00.000Z'),
          (2, 'en', 'Has Cover', '', '![body](https://cdn.example/body.webp)', '<p>img</p>', ${RENDER_VERSION}, 'worker', 'img', 0, '2026-01-01T00:00:00.000Z');
      `,
    });
    try {
      const fill = await h.send("PUT", "/1", makePayload({ slug: "no-cover" }));
      expect(fill.status).toBe(200);
      expect(fill.json.coverImage).toBe("https://cdn.example/hero.webp");
      expect(h.entryRow(1)?.cover_image).toBe("https://cdn.example/hero.webp");
      expect(h.writeBatchBodies.at(-1)?.coverImage).toBe("https://cdn.example/hero.webp");

      const remove = await h.send(
        "PUT",
        "/2",
        makePayload({
          slug: "has-cover",
          coverImage: null,
          translations: [
            {
              locale: "en",
              title: "Has Cover",
              summary: "",
              contentMd: "![body](https://cdn.example/body.webp)",
            },
          ],
        }),
      );
      expect(remove.status).toBe(200);
      expect(remove.json.coverImage).toBeNull();
      expect(h.entryRow(2)?.cover_image).toBeNull();

      h.resetPrepareCalls();
      await h.send(
        "PUT",
        "/1",
        makePayload({ slug: "no-cover", coverImage: "https://cdn.example/explicit.webp" }),
      );
      const explicitPrepares = h.prepareCalls();
      h.resetPrepareCalls();
      await h.send("PUT", "/1", makePayload({ slug: "no-cover", coverImage: null }));
      const candidatePrepares = h.prepareCalls();
      expect(candidatePrepares).toBe(explicitPrepares + 1);
    } finally {
      h.close();
    }
  });

  test("never auto-extracts cover from password-protected entries on POST or PUT", async () => {
    const h = createHarness({
      autoCover: true,
      seedSql: `
        INSERT INTO entries (id, slug, type, status, author_id, cover_image, pinned, pinned_at, listed, allow_raw_html, password_hash, published_at, created_at, updated_at)
        VALUES
          (1, 'already-locked', 'post', 'published', 1, NULL, 0, NULL, 1, 0, 'scrypt$salt$hash', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
          (2, 'to-be-locked', 'post', 'published', 1, NULL, 0, NULL, 1, 0, NULL, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
        INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, render_version, render_mode, plain_text, sort_order, updated_at)
        VALUES
          (1, 'en', 'Already Locked', '', '![secret](https://cdn.example/secret.webp)', '<p>secret</p>', ${RENDER_VERSION}, 'worker', 'secret', 0, '2026-01-01T00:00:00.000Z'),
          (2, 'en', 'To Be Locked', '', 'Text', '<p>Text</p>', ${RENDER_VERSION}, 'worker', 'Text', 0, '2026-01-01T00:00:00.000Z');
      `,
    });
    try {
      // 1. POST with password skips auto-cover and skips site_settings lookup
      h.resetPrepareCalls();
      const postLocked = await h.send(
        "POST",
        "/",
        makePayload({ slug: "post-locked", password: "secret", coverImage: null }),
      );
      expect(postLocked.status).toBe(201);
      expect(postLocked.json.coverImage).toBeNull();
      expect(h.entryRow(Number(postLocked.json.id))?.cover_image).toBeNull();
      expect(h.writeBatchBodies.at(-1)?.coverImage).toBeNull();
      const postLockedPrepares = h.prepareCalls();

      h.resetPrepareCalls();
      const postExplicit = await h.send(
        "POST",
        "/",
        makePayload({
          slug: "post-locked-explicit",
          password: "secret",
          coverImage: "https://cdn.example/public-cover.webp",
        }),
      );
      expect(postExplicit.status).toBe(201);
      expect(postExplicit.json.coverImage).toBe("https://cdn.example/public-cover.webp");
      expect(h.entryRow(Number(postExplicit.json.id))?.cover_image).toBe(
        "https://cdn.example/public-cover.webp",
      );
      expect(postLockedPrepares).toBe(h.prepareCalls());

      // 2. PUT on already-protected entry (password omitted) never leaks body image
      const putAlreadyLocked = await h.send(
        "PUT",
        "/1",
        makePayload({
          slug: "already-locked",
          coverImage: null,
          translations: [
            {
              locale: "en",
              title: "Already Locked",
              summary: "",
              contentMd: "![secret](https://cdn.example/secret.webp)",
            },
          ],
        }),
      );
      expect(putAlreadyLocked.status).toBe(200);
      expect(putAlreadyLocked.json.coverImage).toBeNull();
      expect(h.entryRow(1)?.cover_image).toBeNull();

      // 3. PUT adding a password skips auto-cover
      const putAddingPassword = await h.send(
        "PUT",
        "/2",
        makePayload({
          slug: "to-be-locked",
          password: "secret",
          coverImage: null,
        }),
      );
      expect(putAddingPassword.status).toBe(200);
      expect(putAddingPassword.json.coverImage).toBeNull();
      expect(h.entryRow(2)?.cover_image).toBeNull();

      // 4. PUT clearing password allows auto-cover when cover_image is null
      const putUnlock = await h.send(
        "PUT",
        "/1",
        makePayload({
          slug: "already-locked",
          password: "",
          coverImage: null,
        }),
      );
      expect(putUnlock.status).toBe(200);
      expect(putUnlock.json.coverImage).toBe("https://cdn.example/hero.webp");
      expect(h.entryRow(1)?.cover_image).toBe("https://cdn.example/hero.webp");
    } finally {
      h.close();
    }
  });
});
