import { describe, expect, test } from "bun:test";
import { resolveLocalizedMetadata } from "../localized-meta.ts";
import { RinPluginManifestSchema } from "../plugins.ts";
import * as v from "../validate.ts";

describe("resolveLocalizedMetadata", () => {
  const base = {
    name: "Default Name",
    description: "Default description",
    i18n: {
      "zh-CN": { name: "中文名称", description: "中文描述" },
      ja: { name: "日本語名", description: "日本語の説明" },
      fr: { name: "   ", description: "Description française" },
    },
  };

  test("resolves exact locale match and case-insensitive match", () => {
    expect(resolveLocalizedMetadata(base, "zh-CN")).toEqual({
      name: "中文名称",
      description: "中文描述",
    });
    expect(resolveLocalizedMetadata(base, "zh-cn")).toEqual({
      name: "中文名称",
      description: "中文描述",
    });
  });

  test("falls back to base language prefix and base fields when missing or blank", () => {
    expect(resolveLocalizedMetadata(base, "ja-JP")).toEqual({
      name: "日本語名",
      description: "日本語の説明",
    });
    expect(resolveLocalizedMetadata(base, "zh")).toEqual({
      name: "中文名称",
      description: "中文描述",
    });
    expect(resolveLocalizedMetadata(base, "fr")).toEqual({
      name: "Default Name",
      description: "Description française",
    });
    expect(resolveLocalizedMetadata(base, "en")).toEqual({
      name: "Default Name",
      description: "Default description",
    });
  });

  test("validates i18n map in RinPluginManifestSchema", () => {
    const parsed = v.safeParse(RinPluginManifestSchema, {
      manifestVersion: 2,
      id: "demo-plugin",
      kind: "plugin",
      name: "Demo",
      description: "English description",
      i18n: {
        "zh-CN": {
          name: "演示插件",
          description: "中文插件描述",
        },
      },
      server: "./src/server.ts",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.output.i18n?.["zh-CN"]?.description).toBe("中文插件描述");
    }
  });
});
