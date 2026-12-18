import { describe, expect, test } from "bun:test";
import type { CategoryDTO } from "@openrin/blog-core/contracts";
import { buildCategoryIdsFilter, MAX_CATEGORY_IN_PARAMS } from "../lib/sql.ts";
import {
  buildCategoryTree,
  flattenCategoryTreeWithDepth,
  formatCategoryIndentLabel,
  getCategoryAncestors,
  getCategoryDescendantIds,
  MAX_CATEGORY_TREE_DEPTH,
  type RawCategoryRow,
  slugifyCategory,
  wouldCreateCycle,
} from "../lib/tree.ts";
import { findCategoryNodeBySlug } from "../server/queries.ts";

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

  test("breaks corrupted DB cycles without dropping nodes, creating circular JSON, or overflowing stack", () => {
    const cyclicRows: RawCategoryRow[] = [
      { id: 1, slug: "a", name: "A", description: "", parent_id: 2, sort_order: 0 },
      { id: 2, slug: "b", name: "B", description: "", parent_id: 1, sort_order: 0 },
      { id: 3, slug: "c", name: "C", description: "", parent_id: 2, sort_order: 0 },
      { id: 10, slug: "x", name: "X", description: "", parent_id: 12, sort_order: 0 },
      { id: 11, slug: "y", name: "Y", description: "", parent_id: 10, sort_order: 0 },
      { id: 12, slug: "z", name: "Z", description: "", parent_id: 11, sort_order: 0 },
      { id: 20, slug: "self", name: "Self", description: "", parent_id: 20, sort_order: 0 },
    ];
    const counts = new Map<number, number>([
      [1, 1],
      [2, 2],
      [3, 3],
      [10, 4],
      [11, 5],
      [12, 6],
      [20, 7],
    ]);

    const { flat, tree } = buildCategoryTree(cyclicRows, counts);
    expect(() => JSON.stringify(tree)).not.toThrow();
    expect(flat.map((c) => c.id).sort((a, b) => a - b)).toEqual([1, 2, 3, 10, 11, 12, 20]);
    expect(tree.find((r) => r.id === 1)?.postCount).toBe(6); // 1 + 2 + 3
    expect(tree.find((r) => r.id === 10)?.postCount).toBe(15); // 4 + 5 + 6
    expect(tree.find((r) => r.id === 20)?.postCount).toBe(7);

    // Ancestor / descendant / cycle checks terminate cleanly on cyclic raw inputs
    expect(getCategoryAncestors(flat, 3).map((a) => a.id)).toEqual([1, 2]);
    expect(getCategoryDescendantIds(flat, 1).sort((a, b) => a - b)).toEqual([1, 2, 3]);
    expect(wouldCreateCycle(flat, 1, 3)).toBe(true);
  });

  test("enforces MAX_CATEGORY_TREE_DEPTH and visited guards on deep chains and cyclic DTOs", () => {
    const deepCount = MAX_CATEGORY_TREE_DEPTH + 15;
    const deepRows: RawCategoryRow[] = Array.from({ length: deepCount }, (_, idx) => ({
      id: idx + 1,
      slug: `lvl-${idx + 1}`,
      name: `Level ${idx + 1}`,
      description: "",
      parent_id: idx === 0 ? null : idx,
      sort_order: 0,
    }));

    const { flat, tree } = buildCategoryTree(deepRows);
    expect(tree).toHaveLength(1);
    expect(flat.length).toBeLessThanOrEqual(MAX_CATEGORY_TREE_DEPTH + 1);
    expect(
      getCategoryAncestors(
        deepRows.map((r) => ({ id: r.id, slug: r.slug, name: r.name, parentId: r.parent_id })),
        deepCount,
      ).length,
    ).toBeLessThanOrEqual(MAX_CATEGORY_TREE_DEPTH);
    expect(
      getCategoryDescendantIds(
        deepRows.map((r) => ({ id: r.id, parentId: r.parent_id })),
        1,
      ).length,
    ).toBeLessThanOrEqual(MAX_CATEGORY_TREE_DEPTH + 1);
    expect(flattenCategoryTreeWithDepth(tree).length).toBeLessThanOrEqual(
      MAX_CATEGORY_TREE_DEPTH + 1,
    );

    // Manually constructed circular CategoryDTO graph terminates in findCategoryNodeBySlug
    const cycA: CategoryDTO = {
      id: 1,
      slug: "cyc-a",
      name: "A",
      description: "",
      parentId: 2,
      sortOrder: 0,
      postCount: 0,
      children: [],
    };
    const cycB: CategoryDTO = {
      id: 2,
      slug: "cyc-b",
      name: "B",
      description: "",
      parentId: 1,
      sortOrder: 0,
      postCount: 0,
      children: [cycA],
    };
    cycA.children = [cycB];
    expect(findCategoryNodeBySlug([cycA], "missing")).toBeNull();
    expect(findCategoryNodeBySlug([cycA], "cyc-b")?.id).toBe(2);
  });

  test("buildCategoryIdsFilter caps bound parameters <= 80 and switches to json_each for large sets", () => {
    expect(buildCategoryIdsFilter([])).toBeNull();
    const small = buildCategoryIdsFilter([1, 2, 2, 3, -1, 0, Number.NaN]);
    expect(small).toEqual({
      whereSql: "e.category_id IN (?, ?, ?)",
      whereArgs: [1, 2, 3],
    });

    const largeIds = Array.from({ length: MAX_CATEGORY_IN_PARAMS + 25 }, (_, i) => i + 1);
    const large = buildCategoryIdsFilter(largeIds);
    expect(large).not.toBeNull();
    expect(large!.whereArgs).toHaveLength(1);
    expect(large!.whereSql).toContain("json_each(?)");
    expect(JSON.parse(String(large!.whereArgs[0]))).toEqual(largeIds);
  });
});
