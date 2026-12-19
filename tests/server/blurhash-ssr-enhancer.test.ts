import { describe, expect, test } from "bun:test";
import type { SsrPageDefinition } from "@openrin/plugin-kernel/ssr";
import categoriesSsrPlugin from "../../plugins/categories/src/ssr.tsx";
import entriesSsrPlugin from "../../plugins/entries/src/ssr.tsx";
import tagsSsrPlugin from "../../plugins/tags/src/ssr.tsx";

const VALID_BLURHASH = "LEHV6nWB2yk8pyo0adR*.7kCMdnj";

function capturePages(plugin: { apply: (ctx: never, config: never) => unknown }) {
  const pages = new Map<string, SsrPageDefinition>();
  const mockSsr = {
    addNavItem: () => () => {},
    addSlot: () => () => {},
    addLiveFragment: () => () => {},
    extendPageBatch: () => () => {},
    addPage(def: SsrPageDefinition) {
      pages.set(def.id, def);
      return () => {};
    },
  };
  plugin.apply(
    {
      require: () => mockSsr,
      service: () => undefined,
      onDispose: () => {},
    } as never,
    {} as never,
  );
  return pages;
}

describe("SSR list pages needsEnhancer for BlurHash", () => {
  test("entries:home, tag-detail, and category-detail enable enhancer only when BlurHash is present and enabled", () => {
    const entriesPage = capturePages(entriesSsrPlugin).get("entries:home")!;
    const tagPage = capturePages(tagsSsrPlugin).get("tag-detail")!;
    const catPage = capturePages(categoriesSsrPlugin).get("category-detail")!;

    const withHash = {
      entries: [{ coverImage: "/blob/a.png", coverBlurhash: VALID_BLURHASH }],
    };
    const withFragment = {
      entries: [{ coverImage: `/blob/a.png#blurhash=${VALID_BLURHASH}`, coverBlurhash: null }],
    };
    const withoutHash = {
      entries: [{ coverImage: "/blob/a.png", coverBlurhash: null }],
    };

    for (const page of [entriesPage, tagPage, catPage]) {
      expect(page.needsEnhancer?.(withHash, { blurhashEnabled: true })).toBe(true);
      expect(page.needsEnhancer?.(withFragment, { blurhashEnabled: true })).toBe(true);
      expect(page.needsEnhancer?.(withHash, { blurhashEnabled: false })).toBe(false);
      expect(page.needsEnhancer?.(withoutHash, { blurhashEnabled: true })).toBe(false);
    }
  });
});
