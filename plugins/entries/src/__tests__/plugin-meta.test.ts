import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import "@openrin/blog-core/events";
import {
  type AdminEntryDetailDTO,
  MAX_PLUGIN_META_BYTES,
  MAX_PLUGIN_META_KEYS,
  UpsertEntrySchema,
} from "@openrin/blog-core/contracts";
import {
  type FastBatchContributor,
  fetchEntryPageFast,
  fetchPublishedEntriesBatchFast,
  setEntryPluginMeta,
} from "@openrin/blog-core/fast-reader";
import * as v from "@openrin/contracts/validate";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { createApiApp, type RegisteredServerPluginEntry } from "@openrin/server";
import { hashPassword } from "@openrin/server/crypto";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import {
  createMockTaskQueue,
  TEST_BUILTIN_PLUGINS,
} from "../../../../tests/server/test-plugins.ts";
import { buildUpsertEntryPayload } from "../admin/entry-editor-helpers.ts";

const BASE_MIGRATIONS = [
  "0000_init.sql",
  "0001_moment_translations.sql",
  "0002_entry_translation_order.sql",
  "0003_analytics_timeseries.sql",
  "0004_default_show_untranslated.sql",
  "0005_media_variants.sql",
  "0006_plugin_storage.sql",
  "0007_edge_static_engine.sql",
  "0008_perf_indexes.sql",
  "0009_cleanup_static_and_media_refs.sql",
  "0010_friends_rank_key.sql",
  "0011_entry_password.sql",
  "0012_entry_pinned_at.sql",
  "0013_entries_discovery_perf_indexes.sql",
  "0017_entry_raw_html.sql",
];

function makeBaseEntryPayload(extra: Record<string, unknown> = {}) {
  return {
    slug: "meta-post",
    type: "post",
    status: "published",
    pinned: false,
    listed: true,
    translations: [{ locale: "en", title: "Meta Post", summary: "Summary", contentMd: "Hello" }],
    ...extra,
  };
}

describe("entries pluginMeta pass-through", () => {
  test("UpsertEntrySchema validates pluginMeta bounds and blocks prototype keys", () => {
    const valid = v.safeParse(
      UpsertEntrySchema,
      makeBaseEntryPayload({ pluginMeta: { "custom-fields": { badge: "Featured" } } }),
    );
    expect(valid.success).toBe(true);

    const protoObj = Object.defineProperty({}, "__proto__", {
      value: { polluted: true },
      enumerable: true,
    });
    const protoRes = v.safeParse(UpsertEntrySchema, makeBaseEntryPayload({ pluginMeta: protoObj }));
    expect(protoRes.success).toBe(false);

    const nestedProto = {
      "custom-fields": Object.defineProperty({}, "__proto__", {
        value: { polluted: true },
        enumerable: true,
      }),
    };
    expect(
      v.safeParse(UpsertEntrySchema, makeBaseEntryPayload({ pluginMeta: nestedProto })).success,
    ).toBe(false);

    let deep: unknown = "leaf";
    for (let i = 0; i < 18; i++) deep = { next: deep };
    expect(
      v.safeParse(UpsertEntrySchema, makeBaseEntryPayload({ pluginMeta: { deep } })).success,
    ).toBe(false);

    const tooManyKeys: Record<string, unknown> = {};
    for (let i = 0; i <= MAX_PLUGIN_META_KEYS; i++) {
      tooManyKeys[`ns-${i}`] = i;
    }
    expect(
      v.safeParse(UpsertEntrySchema, makeBaseEntryPayload({ pluginMeta: tooManyKeys })).success,
    ).toBe(false);

    expect(
      v.safeParse(
        UpsertEntrySchema,
        makeBaseEntryPayload({ pluginMeta: { big: "x".repeat(MAX_PLUGIN_META_BYTES) } }),
      ).success,
    ).toBe(false);
  });

  test("buildUpsertEntryPayload forwards non-empty pluginMeta and omits empty", () => {
    const base = {
      slug: "hello",
      type: "post" as const,
      status: "draft" as const,
      pinned: false,
      listed: true,
      coverImage: "",
      tagsText: "",
      translations: [
        { locale: "en" as const, title: "Hello", summary: "", aiSummary: "", contentMd: "Hi" },
      ],
    };
    expect(buildUpsertEntryPayload(base).pluginMeta).toBeUndefined();
    expect(buildUpsertEntryPayload({ ...base, pluginMeta: {} }).pluginMeta).toBeUndefined();
    expect(
      buildUpsertEntryPayload({ ...base, pluginMeta: { cf: { subtitle: "Sub" } } }).pluginMeta,
    ).toEqual({ cf: { subtitle: "Sub" } });
  });

  test("server forwards pluginMeta to write/after/hydrate hooks and hides it on protected fast-reader entries", async () => {
    const sqlite = new Database(":memory:");
    for (const name of BASE_MIGRATIONS) {
      sqlite.exec(readFileSync(resolve(import.meta.dir, "../../../../migrations", name), "utf8"));
    }
    const now = "2026-12-23T00:00:00.000Z";
    const passwordHash = await hashPassword("secret123456");
    sqlite
      .prepare(
        "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', ?, 'admin', 'active', ?, ?)",
      )
      .run(passwordHash, now, now);
    sqlite
      .prepare(
        'INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (\'site.initialized\', \'true\', 1, ?), (\'i18n.config\', \'{"defaultLocale":"en","enabledLocales":["en"],"showUntranslatedInList":true}\', 1, ?)',
      )
      .run(now, now);

    const captured: {
      write?: Array<{ isNew: boolean; pluginMeta?: Readonly<Record<string, unknown>> }>;
      afterCreate?: Readonly<Record<string, unknown>>;
      afterUpdate?: Readonly<Record<string, unknown>>;
    } = { write: [] };
    const storedByEntry = new Map<number, Record<string, unknown>>();

    const testMetaPlugin = defineServerPlugin({
      id: "test-custom-fields",
      apply(ctx) {
        ctx.on("entry:write-batch", ({ isNew, entryId, pluginMeta }) => {
          captured.write?.push({ isNew, pluginMeta });
          if (!isNew && entryId > 0 && pluginMeta) {
            storedByEntry.set(entryId, { ...pluginMeta });
          }
        });
        ctx.on("entry:after-create", ({ entryId, pluginMeta }) => {
          captured.afterCreate = pluginMeta;
          if (pluginMeta) storedByEntry.set(entryId, { ...pluginMeta });
        });
        ctx.on("entry:after-update", ({ entryId, pluginMeta }) => {
          captured.afterUpdate = pluginMeta;
          if (pluginMeta) storedByEntry.set(entryId, { ...pluginMeta });
        });
        ctx.on("entry:hydrate-batch-plan", ({ entryIds, applyResults }) => {
          applyResults.push((_results, _offset, items) => {
            for (const item of items) {
              const id = Number(item.id);
              if ((!entryIds || entryIds.includes(id)) && storedByEntry.has(id)) {
                item.pluginMeta = storedByEntry.get(id);
              }
            }
            return 0;
          });
        });
      },
    });

    const d1 = createSqliteD1Mock(sqlite);
    const queue = createMockTaskQueue();
    const testMetaPluginEntry: RegisteredServerPluginEntry = {
      id: testMetaPlugin.id,
      defaultEnabled: true,
      manifest: {
        id: testMetaPlugin.id,
        name: testMetaPlugin.id,
        description: "Test custom fields plugin",
        defaultEnabled: true,
        slots: [],
        community: false,
      },
      load: () => testMetaPlugin,
    };
    const app = createApiApp({
      plugins: [...TEST_BUILTIN_PLUGINS, testMetaPluginEntry],
    });
    const env = { DB: d1, JWT_SECRET: "test-secret", TASK_QUEUE: queue.binding };

    const loginRes = await app.fetch(
      new Request("http://localhost/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin", password: "secret123456", mode: "cookie" }),
      }),
      env,
    );
    const cookie = (loginRes.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

    const createRes = await app.fetch(
      new Request("http://localhost/v1/admin/entries", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify(
          makeBaseEntryPayload({ pluginMeta: { "custom-fields": { rating: 5 } } }),
        ),
      }),
      env,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: number; slug: string };
    expect(captured.write?.[0]).toEqual({
      isNew: true,
      pluginMeta: { "custom-fields": { rating: 5 } },
    });
    expect(captured.afterCreate).toEqual({ "custom-fields": { rating: 5 } });

    const updateRes = await app.fetch(
      new Request(`http://localhost/v1/admin/entries/${created.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify(
          makeBaseEntryPayload({ pluginMeta: { "custom-fields": { rating: 4 } } }),
        ),
      }),
      env,
    );
    expect(updateRes.status).toBe(200);
    expect(captured.write?.[1]).toEqual({
      isNew: false,
      pluginMeta: { "custom-fields": { rating: 4 } },
    });
    expect(captured.afterUpdate).toEqual({ "custom-fields": { rating: 4 } });

    const detailRes = await app.fetch(
      new Request(`http://localhost/v1/admin/entries/${created.id}`, {
        headers: { Cookie: cookie },
      }),
      env,
    );
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as AdminEntryDetailDTO;
    expect(detail.pluginMeta).toEqual({ "custom-fields": { rating: 4 } });

    // Create a password-protected entry and ensure fast-reader omits pluginMeta on it
    const secretRes = await app.fetch(
      new Request("http://localhost/v1/admin/entries", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify(
          makeBaseEntryPayload({
            slug: "secret-meta-post",
            password: "pw123",
            pluginMeta: { "custom-fields": { secret: true } },
          }),
        ),
      }),
      env,
    );
    expect(secretRes.status).toBe(201);
    const secretCreated = (await secretRes.json()) as { id: number };

    const metaContributor: FastBatchContributor = {
      buildStatements: (session) => [session.prepare("SELECT 1")],
      parseResults(_results, _offset, state) {
        setEntryPluginMeta(state, created.id, "custom-fields", { rating: 4 });
        setEntryPluginMeta(state, secretCreated.id, "custom-fields", { secret: true });
        return 1;
      },
    };
    const detailContrib: FastBatchContributor = {
      buildStatements: (session) => [session.prepare("SELECT 1")],
      parseResults(_results, _offset, state) {
        setEntryPluginMeta(state, null, "custom-fields", { leaked: "must-hide-when-protected" });
        return 1;
      },
    };

    const listFast = await fetchPublishedEntriesBatchFast(d1, {
      type: "post",
      contributors: [metaContributor],
    });
    const listItems = listFast.mapEntries("en").items;
    expect(listItems.find((i) => i.id === created.id)?.pluginMeta).toEqual({
      "custom-fields": { rating: 4 },
    });
    expect(listItems.find((i) => i.id === secretCreated.id)?.pluginMeta).toBeUndefined();

    const pubDetail = (
      await fetchEntryPageFast(d1, "meta-post", undefined, {
        type: "post",
        contributors: [detailContrib],
        locale: "en",
      })
    ).buildEntry("en");
    expect(pubDetail?.entry.pluginMeta).toEqual({
      "custom-fields": { leaked: "must-hide-when-protected" },
    });

    const lockedDetail = (
      await fetchEntryPageFast(d1, "secret-meta-post", undefined, {
        type: "post",
        contributors: [detailContrib],
        locale: "en",
      })
    ).buildEntry("en");
    expect(lockedDetail?.entry.isProtected).toBe(true);
    expect(lockedDetail?.entry.pluginMeta).toBeUndefined();
  });
});
