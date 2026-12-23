import { describe, expect, test } from "bun:test";
import type { RinEnv } from "@openrin/server";
import { buildMomentsPaths, MOMENTS_PAGE_SIZE } from "../mirror/paths.ts";
import { prepareMirrorPlan } from "../mirror/plan.ts";
import { MANIFEST_KEY } from "../mirror/types.ts";

function createMirrorEnv(params: {
  momentsCount: number;
  momentsEnabled: boolean;
  manifestKeys: string[];
}) {
  const bucketStore = new Map<string, string>([
    [
      MANIFEST_KEY,
      JSON.stringify({
        epoch: 1,
        updatedAt: "2026-12-19T00:00:00.000Z",
        keys: params.manifestKeys,
        entryKeys: {},
      }),
    ],
  ]);

  const settingsRows = [
    {
      key: "i18n.config",
      value_json: JSON.stringify({ defaultLocale: "en", enabledLocales: ["en", "zh-CN"] }),
    },
    {
      key: "modules.states",
      value_json: JSON.stringify({ moments: params.momentsEnabled }),
    },
  ];

  const mockDb = {
    prepare(sql: string) {
      return {
        _sql: sql,
        bind() {
          return this;
        },
        async first<T>() {
          if (sql.includes("FROM moments")) {
            return { cnt: params.momentsCount } as T;
          }
          return null;
        },
        async all<T>() {
          if (sql.includes("FROM site_settings")) {
            return { results: settingsRows } as { results: T[] };
          }
          return { results: [] };
        },
      };
    },
    async batch(stmts: Array<{ _sql: string }>) {
      return stmts.map((stmt) => {
        if (stmt._sql.includes("FROM site_settings")) {
          return { results: settingsRows };
        }
        if (stmt._sql.includes("FROM moments")) {
          return { results: [{ cnt: params.momentsCount }] };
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

  return {
    DB: mockDb,
    SITE_BUCKET: bucket,
  } as unknown as RinEnv;
}

describe("moments multi-page R2 mirror", () => {
  test("buildMomentsPaths generates localized /moments and /moments/page/2..N", () => {
    expect(buildMomentsPaths(["en", "zh-CN"], "en", 0, MOMENTS_PAGE_SIZE)).toEqual([
      "/moments",
      "/zh-cn/moments",
    ]);
    expect(buildMomentsPaths(["en", "zh-CN"], "en", 45, MOMENTS_PAGE_SIZE)).toEqual([
      "/moments",
      "/moments/page/2",
      "/moments/page/3",
      "/zh-cn/moments",
      "/zh-cn/moments/page/2",
      "/zh-cn/moments/page/3",
    ]);
  });

  test("full moments plan writes pages 1..N and prunes stale /moments/page/* keys", async () => {
    const env = createMirrorEnv({
      momentsCount: 25,
      momentsEnabled: true,
      manifestKeys: [
        "index.html",
        "moments/index.html",
        "moments/page/2/index.html",
        "moments/page/3/index.html",
        "zh-cn/moments/index.html",
        "zh-cn/moments/page/2/index.html",
        "zh-cn/moments/page/3/index.html",
      ],
    });

    const plan = await prepareMirrorPlan(env, { scope: "full" });
    expect(plan).not.toBeNull();
    expect(plan!.pathsToWrite).toEqual(
      expect.arrayContaining([
        "/moments",
        "/moments/page/2",
        "/zh-cn/moments",
        "/zh-cn/moments/page/2",
      ]),
    );
    expect(plan!.keysToDelete).toEqual([
      "moments/page/3/index.html",
      "zh-cn/moments/page/3/index.html",
    ]);
  });

  test("full moments plan deletes all moments pages when module disabled", async () => {
    const env = createMirrorEnv({
      momentsCount: 40,
      momentsEnabled: false,
      manifestKeys: [
        "index.html",
        "moments/index.html",
        "moments/page/2/index.html",
        "zh-CN/moments/index.html",
      ],
    });

    const plan = await prepareMirrorPlan(env, { scope: "full" });
    expect(plan).not.toBeNull();
    expect(plan!.pathsToWrite.some((p) => p.includes("/moments"))).toBe(false);
    expect(plan!.keysToDelete).toEqual([
      "moments/index.html",
      "moments/page/2/index.html",
      "zh-CN/moments/index.html",
    ]);
  });
});
