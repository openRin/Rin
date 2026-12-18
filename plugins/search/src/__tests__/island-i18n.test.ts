import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { SupportedLocale } from "@openrin/contracts/lite";
import type { I18nKey } from "@openrin/i18n";
import { loadSearchPublicTranslator } from "../i18n/island-async.ts";

const LOCALES: readonly SupportedLocale[] = ["zh-CN", "zh-TW", "en", "ja"];
const SRC_DIR = resolve(import.meta.dir, "..");

function extractIslandKeys(files: readonly string[]): string[] {
  const keys = new Set<string>();
  const re = /\bt\(\s*["']([a-zA-Z0-9_-]+\.[a-zA-Z0-9_.-]+)["']/g;
  for (const rel of files) {
    const text = readFileSync(resolve(SRC_DIR, rel), "utf8");
    for (const match of text.matchAll(re)) {
      if (match[1]) keys.add(match[1]);
    }
  }
  return [...keys].sort();
}

describe("search plugin standalone island i18n", () => {
  test("loadSearchPublicTranslator resolves every search island key across all 4 locales", async () => {
    const keys = extractIslandKeys(["island.ts"]);
    expect(keys).toContain("search.placeholder");
    expect(keys).toContain("search.typePost");
    expect(keys).toContain("search.typePage");

    for (const locale of LOCALES) {
      const t = await loadSearchPublicTranslator(locale);
      const unresolved = keys.filter((k) => t(k as I18nKey) === k);
      expect(unresolved).toEqual([]);
    }
  });
});
