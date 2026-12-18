import type { CategoryDTO, CategorySummaryDTO } from "@openrin/blog-core/contracts";

export interface RawCategoryRow {
  id: number;
  slug: string;
  name: string;
  description: string;
  parent_id: number | null;
  sort_order: number;
  created_at?: string;
  updated_at?: string;
}

export interface FlattenedCategoryNode {
  category: CategoryDTO;
  depth: number;
}

export function slugifyCategory(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "");
}

function compareCategories(
  a: { sortOrder: number; id: number; name: string },
  b: { sortOrder: number; id: number; name: string },
): number {
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
  if (a.id !== b.id) return a.id - b.id;
  return a.name.localeCompare(b.name);
}

export function buildCategoryTree(
  rows: readonly RawCategoryRow[],
  directCounts: ReadonlyMap<number, number> = new Map(),
): { flat: CategoryDTO[]; tree: CategoryDTO[] } {
  const byId = new Map<number, CategoryDTO>();
  for (const row of rows) {
    byId.set(row.id, {
      id: row.id,
      slug: row.slug,
      name: row.name,
      description: row.description ?? "",
      parentId: row.parent_id ?? null,
      sortOrder: Number(row.sort_order ?? 0),
      postCount: Number(directCounts.get(row.id) ?? 0),
      children: [],
    });
  }

  const roots: CategoryDTO[] = [];
  for (const node of byId.values()) {
    const parent =
      node.parentId !== null && node.parentId !== node.id ? byId.get(node.parentId) : undefined;
    if (parent) {
      parent.children!.push(node);
    } else {
      roots.push(node);
    }
  }

  const sortRecursive = (nodes: CategoryDTO[], visited: Set<number>): void => {
    nodes.sort(compareCategories);
    for (const node of nodes) {
      if (visited.has(node.id)) continue;
      visited.add(node.id);
      if (node.children && node.children.length > 0) {
        sortRecursive(node.children, visited);
      }
    }
  };
  sortRecursive(roots, new Set());

  const aggregateCounts = (node: CategoryDTO, visited: Set<number>): number => {
    if (visited.has(node.id)) return 0;
    visited.add(node.id);
    let total = node.postCount;
    for (const child of node.children ?? []) {
      total += aggregateCounts(child, visited);
    }
    node.postCount = total;
    return total;
  };
  for (const root of roots) {
    aggregateCounts(root, new Set());
  }

  const flat: CategoryDTO[] = [];
  const collectFlat = (nodes: CategoryDTO[], visited: Set<number>): void => {
    for (const node of nodes) {
      if (visited.has(node.id)) continue;
      visited.add(node.id);
      flat.push({
        id: node.id,
        slug: node.slug,
        name: node.name,
        description: node.description,
        parentId: node.parentId,
        sortOrder: node.sortOrder,
        postCount: node.postCount,
      });
      if (node.children?.length) {
        collectFlat(node.children, visited);
      }
    }
  };
  collectFlat(roots, new Set());

  return { flat, tree: roots };
}

export function getCategoryAncestors(
  categories: readonly Pick<CategoryDTO, "id" | "slug" | "name" | "parentId">[],
  categoryId: number,
): CategorySummaryDTO[] {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const current = byId.get(categoryId);
  if (!current) return [];

  const ancestors: CategorySummaryDTO[] = [];
  const visited = new Set<number>([categoryId]);
  let parentId = current.parentId;
  while (parentId !== null && !visited.has(parentId)) {
    visited.add(parentId);
    const parent = byId.get(parentId);
    if (!parent) break;
    ancestors.unshift({ id: parent.id, slug: parent.slug, name: parent.name });
    parentId = parent.parentId;
  }
  return ancestors;
}

export function getCategoryDescendantIds(
  categories: readonly Pick<CategoryDTO, "id" | "parentId">[],
  categoryId: number,
): number[] {
  const childrenByParent = new Map<number, number[]>();
  for (const c of categories) {
    if (c.parentId !== null) {
      const list = childrenByParent.get(c.parentId) ?? [];
      list.push(c.id);
      childrenByParent.set(c.parentId, list);
    }
  }

  const result: number[] = [];
  const visited = new Set<number>();
  const queue = [categoryId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (visited.has(cur)) continue;
    visited.add(cur);
    result.push(cur);
    for (const childId of childrenByParent.get(cur) ?? []) {
      if (!visited.has(childId)) queue.push(childId);
    }
  }
  return result;
}

export function wouldCreateCycle(
  categories: readonly Pick<CategoryDTO, "id" | "parentId">[],
  categoryId: number,
  nextParentId: number | null,
): boolean {
  if (nextParentId === null) return false;
  if (nextParentId === categoryId) return true;
  const descendants = new Set(getCategoryDescendantIds(categories, categoryId));
  return descendants.has(nextParentId);
}

export function flattenCategoryTreeWithDepth(
  tree: readonly CategoryDTO[],
  excludeIds?: ReadonlySet<number>,
): FlattenedCategoryNode[] {
  const result: FlattenedCategoryNode[] = [];
  const visited = new Set<number>();

  const walk = (nodes: readonly CategoryDTO[], depth: number): void => {
    for (const node of nodes) {
      if (visited.has(node.id) || excludeIds?.has(node.id)) continue;
      visited.add(node.id);
      result.push({ category: node, depth });
      if (node.children?.length) {
        walk(node.children, depth + 1);
      }
    }
  };
  walk(tree, 0);
  return result;
}

export function formatCategoryIndentLabel(name: string, depth: number): string {
  if (depth <= 0) return name;
  return `${"\u2003".repeat(depth)}↳ ${name}`;
}
