import { describe, expect, test } from "bun:test";
import type { TagDTO } from "@openrin/blog-core/contracts";
import {
  addTagValues,
  filterTagSuggestions,
  getCreatableTagValue,
  parseTagsText,
  removeTagAt,
  resolveTagDisplayLabel,
  serializeTagsText,
} from "../admin/entry-tag-helpers.ts";

const SAMPLE_TAGS: TagDTO[] = [
  { id: 1, slug: "cloudflare", name: "Cloudflare", count: 12 },
  { id: 2, slug: "cloudflare-workers", name: "Cloudflare Workers", count: 5 },
  { id: 3, slug: "vue", name: "Vue", count: 8 },
  { id: 4, slug: "前端开发", name: "前端开发", count: 3 },
];

describe("entry-tag-helpers (#365)", () => {
  test("parses comma-separated tags (ASCII & CJK), trims whitespace, and deduplicates case-insensitively", () => {
    expect(parseTagsText(" cloudflare, Vue ， Cloudflare , , 前端开发 ")).toEqual([
      "cloudflare",
      "Vue",
      "前端开发",
    ]);
    expect(serializeTagsText(["cloudflare", "vue"])).toBe("cloudflare, vue");
  });

  test("adds single or comma-separated tags, maps matching names to existing slug, and avoids duplicates", () => {
    const afterFirst = addTagValues(["vue"], "Cloudflare, astro", SAMPLE_TAGS);
    expect(afterFirst).toEqual(["vue", "cloudflare", "astro"]);

    // Duplicate by name or slug is ignored
    expect(addTagValues(afterFirst, "CLOUDFLARE, Vue", SAMPLE_TAGS)).toEqual(afterFirst);
  });

  test("removes tag by index safely", () => {
    expect(removeTagAt(["a", "b", "c"], 1)).toEqual(["a", "c"]);
    expect(removeTagAt(["a", "b"], 5)).toEqual(["a", "b"]);
  });

  test("resolves display label from available tags and falls back to raw value", () => {
    expect(resolveTagDisplayLabel("cloudflare", SAMPLE_TAGS)).toBe("Cloudflare");
    expect(resolveTagDisplayLabel("brand-new", SAMPLE_TAGS)).toBe("brand-new");
  });

  test("filters suggestions excluding selected tags and prioritizes prefix matches", () => {
    const allUnselected = filterTagSuggestions(SAMPLE_TAGS, ["vue"], "");
    expect(allUnselected.map((t) => t.slug)).toEqual([
      "cloudflare",
      "cloudflare-workers",
      "前端开发",
    ]);

    const filtered = filterTagSuggestions(SAMPLE_TAGS, [], "work");
    expect(filtered.map((t) => t.slug)).toEqual(["cloudflare-workers"]);

    const prefixPriority = filterTagSuggestions(
      [
        { id: 10, slug: "edge-workers", name: "Edge Workers", count: 20 },
        { id: 11, slug: "workers", name: "Workers", count: 4 },
      ],
      [],
      "work",
    );
    expect(prefixPriority.map((t) => t.slug)).toEqual(["workers", "edge-workers"]);
  });

  test("offers create option only for non-empty, non-selected, non-exact-existing queries", () => {
    expect(getCreatableTagValue(SAMPLE_TAGS, [], "")).toBeNull();
    expect(getCreatableTagValue(SAMPLE_TAGS, [], "   ")).toBeNull();
    // Exact existing tag (unselected) should be chosen from suggestions, not duplicated as create
    expect(getCreatableTagValue(SAMPLE_TAGS, [], "Cloudflare")).toBeNull();
    // Already selected tag should not be offered as create
    expect(getCreatableTagValue(SAMPLE_TAGS, ["custom-tag"], "Custom-Tag")).toBeNull();
    // Brand new tag is offered cleanly
    expect(getCreatableTagValue(SAMPLE_TAGS, ["vue"], "  typescript  ")).toBe("typescript");
    // Graceful degradation when no existing tags are available
    expect(getCreatableTagValue([], [], "first-tag")).toBe("first-tag");
  });
});
