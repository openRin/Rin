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
      }),
    ],
  ]);

  const settingsRows = [
    {
      key: "i18n.config",
      value_json: JSON.stringify({ defaultLocale: "en", enabledLocales: ["en", "zh-CN"] }),
    },
    { key: "site.page_size", value_json: JSON.stringify(10) },
    { key: "modules.states", value_json: JSON.stringify({ tags: true }) },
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
        if (stmt._sql.includes("tags t")) return { results: params.tags };
        if (stmt._sql.includes("FROM entries")) {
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

  test("full mirror plan includes multi-page tag detail routes, prunes stale pages, and omits entryTags", async () => {
    const env = createTagMirrorEnv({
      tags: [{ slug: "tech", cnt: 25 }],
      manifestKeys: [
        "post/hello/index.html",
        "tags/tech/index.html",
        "tags/tech/page/4/index.html",
        "zh-cn/tags/tech/page/4/index.html",
      ],
    });
    const plan = await prepareMirrorPlan(env, { scope: "full" });
    expect(plan).not.toBeNull();
    expect(plan!.pathsToWrite).toContain("/tags/tech");
    expect(plan!.pathsToWrite).toContain("/tags/tech/page/2");
    expect(plan!.pathsToWrite).toContain("/tags/tech/page/3");
    expect(plan!.pathsToWrite).toContain("/zh-cn/tags/tech/page/3");
    expect(plan!.keysToDelete).toEqual(
      expect.arrayContaining(["tags/tech/page/4/index.html", "zh-cn/tags/tech/page/4/index.html"]),
    );
    expect("entryTags" in plan!).toBe(false);
  });
});
