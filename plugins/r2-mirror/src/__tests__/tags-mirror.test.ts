import { describe, expect, test } from "bun:test";
import type { RinEnv } from "@openrin/server";
import { buildTagPaths } from "../mirror/paths.ts";
import { prepareMirrorPlan } from "../mirror/plan.ts";
import { MANIFEST_KEY } from "../mirror/types.ts";

function createTagMirrorEnv(params: {
  tags: Array<{ slug: string; cnt: number }>;
  manifestKeys: string[];
  entries?: Array<{ id: number; slug: string; type: "post" | "page"; listed: number }>;
}) {
  const bucketStore = new Map<string, string>([
    [
      MANIFEST_KEY,
      JSON.stringify({
        epoch: 1,
        updatedAt: "2026-12-19T00:00:00.000Z",
        keys: params.manifestKeys,
        entryKeys: { "1": ["post/hello/index.html", "zh-cn/post/hello/index.html"] },
      }),
    ],
  ]);

  const settingsRows = [
    {
      key: "i18n.config",
      value_json: JSON.stringify({ defaultLocale: "en", enabledLocales: ["en", "zh-CN"] }),
    },
    {
      key: "site.page_size",
      value_json: JSON.stringify(10),
    },
    {
      key: "modules.states",
      value_json: JSON.stringify({}),
    },
  ];

  const mockDb = {
    prepare(sql: string) {
      return {
        _sql: sql,
        bind() {
          return this;
        },
        async first() {
          return null;
        },
        async all() {
          if (sql.includes("FROM site_settings")) return { results: settingsRows };
          return { results: [] };
        },
      };
    },
    async batch(stmts: Array<{ _sql: string }>) {
      return stmts.map((stmt) => {
        if (stmt._sql.includes("FROM site_settings")) return { results: settingsRows };
        if (stmt._sql.includes("COUNT(*) AS cnt FROM entries")) return { results: [{ cnt: 25 }] };
        if (stmt._sql.includes("FROM tags t")) return { results: params.tags };
        if (stmt._sql.includes("FROM entries WHERE")) {
          return {
            results: params.entries ?? [{ id: 1, slug: "hello", type: "post", listed: 1 }],
          };
        }
        return { results: [] };
      });
    },
  };

  const bucket = {
    async get(key: string) {
      const val = bucketStore.get(key);
      if (val === undefined) return null;
      return { text: async () => val };
    },
    async put(key: string, val: string) {
      bucketStore.set(key, val);
    },
    async delete() {},
  };

  return { DB: mockDb, SITE_BUCKET: bucket } as unknown as RinEnv;
}

describe("tags multi-page R2 mirror", () => {
  test("buildTagPaths generates localized /tags/:slug and /tags/:slug/page/2..N", () => {
    expect(buildTagPaths(["en", "zh-CN"], "en", "tech", 25, 10)).toEqual([
      "/tags/tech",
      "/tags/tech/page/2",
      "/tags/tech/page/3",
      "/zh-cn/tags/tech",
      "/zh-cn/tags/tech/page/2",
      "/zh-cn/tags/tech/page/3",
    ]);
  });

  test("full mirror plan includes multi-page tag detail routes", async () => {
    const env = createTagMirrorEnv({
      tags: [{ slug: "tech", cnt: 25 }],
      manifestKeys: [],
    });
    const plan = await prepareMirrorPlan(env, { scope: "full" });
    expect(plan).not.toBeNull();
    expect(plan!.pathsToWrite).toContain("/tags/tech");
    expect(plan!.pathsToWrite).toContain("/tags/tech/page/2");
    expect(plan!.pathsToWrite).toContain("/tags/tech/page/3");
    expect(plan!.pathsToWrite).toContain("/zh-cn/tags/tech/page/3");
  });

  test("incremental entry plan refreshes touched tag pages and prunes stale pages", async () => {
    const env = createTagMirrorEnv({
      tags: [{ slug: "tech", cnt: 15 }],
      manifestKeys: [
        "post/hello/index.html",
        "tags/tech/index.html",
        "tags/tech/page/2/index.html",
        "tags/tech/page/3/index.html",
        "zh-cn/tags/tech/page/3/index.html",
      ],
    });
    const plan = await prepareMirrorPlan(env, { scope: "entry", entryId: 1 });
    expect(plan).not.toBeNull();
    expect(plan!.pathsToWrite).toContain("/tags/tech");
    expect(plan!.pathsToWrite).toContain("/tags/tech/page/2");
    expect(plan!.pathsToWrite).toContain("/zh-cn/tags/tech/page/2");
    expect(plan!.keysToDelete).toEqual([
      "tags/tech/page/3/index.html",
      "zh-cn/tags/tech/page/3/index.html",
    ]);
  });
});
