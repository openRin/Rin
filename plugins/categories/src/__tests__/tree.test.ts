import { describe, expect, test } from "bun:test";
import {
  buildCategoryTree,
  flattenCategoryTreeWithDepth,
  formatCategoryIndentLabel,
  getCategoryAncestors,
  getCategoryDescendantIds,
  type RawCategoryRow,
  slugifyCategory,
  wouldCreateCycle,
} from "../lib/tree.ts";

describe("categories tree helpers", () => {
  const sampleRows: RawCategoryRow[] = [
    { id: 1, slug: "tech", name: "Tech", description: "All tech", parent_id: null, sort_order: 2 },
    { id: 2, slug: "life", name: "Life", description: "", parent_id: null, sort_order: 1 },
    { id: 3, slug: "frontend", name: "Frontend", description: "", parent_id: 1, sort_order: 1 },
    { id: 4, slug: "backend", name: "Backend", description: "", parent_id: 1, sort_order: 2 },
    { id: 5, slug: "vue", name: "Vue", description: "Vue 3", parent_id: 3, sort_order: 0 },
  ];

  test("slugifyCategory normalizes Latin and CJK strings cleanly", () => {
    expect(slugifyCategory("  Hello World!! ")).toBe("hello-world");
    expect(slugifyCategory("Frontend / Vue 3")).toBe("frontend-vue-3");
    expect(slugifyCategory("前端 笔记")).toBe("前端-笔记");
    expect(slugifyCategory("!!!")).toBe("");
  });

  test("buildCategoryTree builds ordered hierarchy and aggregates descendant post counts", () => {
    const directCounts = new Map<number, number>([
      [1, 1],
      [2, 2],
      [3, 3],
      [4, 4],
      [5, 5],
    ]);
    const { flat, tree } = buildCategoryTree(sampleRows, directCounts);

    expect(tree.map((c) => c.slug)).toEqual(["life", "tech"]);
    expect(tree[0]?.postCount).toBe(2);
    expect(tree[1]?.postCount).toBe(13); // 1 + (3 + 5) + 4
    expect(tree[1]?.children?.map((c) => c.slug)).toEqual(["frontend", "backend"]);
    expect(tree[1]?.children?.[0]?.postCount).toBe(8); // 3 + 5
    expect(tree[1]?.children?.[0]?.children?.[0]?.slug).toBe("vue");
    expect(tree[1]?.children?.[0]?.children?.[0]?.postCount).toBe(5);
    expect(flat.map((c) => c.slug)).toEqual(["life", "tech", "frontend", "vue", "backend"]);
  });

  test("getCategoryAncestors returns breadcrumb chain from root to parent", () => {
    const { flat } = buildCategoryTree(sampleRows);
    expect(getCategoryAncestors(flat, 1)).toEqual([]);
    expect(getCategoryAncestors(flat, 3).map((a) => a.slug)).toEqual(["tech"]);
    expect(getCategoryAncestors(flat, 5).map((a) => a.slug)).toEqual(["tech", "frontend"]);
  });

  test("getCategoryDescendantIds collects self and all nested descendants", () => {
    const { flat } = buildCategoryTree(sampleRows);
    expect(getCategoryDescendantIds(flat, 1).sort((a, b) => a - b)).toEqual([1, 3, 4, 5]);
    expect(getCategoryDescendantIds(flat, 3).sort((a, b) => a - b)).toEqual([3, 5]);
    expect(getCategoryDescendantIds(flat, 5)).toEqual([5]);
  });

  test("wouldCreateCycle rejects self-parenting and moving under any descendant", () => {
    const { flat } = buildCategoryTree(sampleRows);
    expect(wouldCreateCycle(flat, 1, 1)).toBe(true);
    expect(wouldCreateCycle(flat, 1, 3)).toBe(true);
    expect(wouldCreateCycle(flat, 1, 5)).toBe(true);
    expect(wouldCreateCycle(flat, 3, 5)).toBe(true);
    expect(wouldCreateCycle(flat, 1, 2)).toBe(false);
    expect(wouldCreateCycle(flat, 5, null)).toBe(false);
    expect(wouldCreateCycle(flat, 4, 3)).toBe(false);
  });

  test("flattenCategoryTreeWithDepth excludes self and descendants and formats labels", () => {
    const { flat, tree } = buildCategoryTree(sampleRows);
    const exclude = new Set(getCategoryDescendantIds(flat, 3));
    const options = flattenCategoryTreeWithDepth(tree, exclude);
    expect(options.map((o) => `${o.depth}:${o.category.slug}`)).toEqual([
      "0:life",
      "0:tech",
      "1:backend",
    ]);
    expect(formatCategoryIndentLabel("Tech", 0)).toBe("Tech");
    expect(formatCategoryIndentLabel("Backend", 1)).toContain("↳ Backend");
  });
});
