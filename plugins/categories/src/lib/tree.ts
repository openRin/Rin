import type { CategoryDTO, CategorySummaryDTO } from "@openrin/blog-core/contracts";

export const MAX_CATEGORY_TREE_DEPTH = 32;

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

/**
 * Identify nodes whose parent link must be severed to guarantee an acyclic forest
 * even when DB rows contain corrupted parent_id cycles (e.g. A -> B -> A).
 * For each cycle, the node with the smallest numeric id is promoted to a root.
 */
function findCycleBreakNodeIds(byId: ReadonlyMap<number, CategoryDTO>): Set<number> {
  const breakIds = new Set<number>();
  const resolved = new Set<number>();

  for (const startId of byId.keys()) {
    if (resolved.has(startId)) continue;
    const pathIndex = new Map<number, number>();
    const path: number[] = [];
    let curId: number | null = startId;

    while (curId !== null && !resolved.has(curId)) {
      const seenAt = pathIndex.get(curId);
      if (seenAt !== undefined) {
        let minCycleId = path[seenAt]!;
        for (let i = seenAt + 1; i < path.length; i++) {
          if (path[i]! < minCycleId) minCycleId = path[i]!;
        }
        breakIds.add(minCycleId);
        break;
      }
      const node = byId.get(curId);
      if (!node) break;
      pathIndex.set(curId, path.length);
      path.push(curId);
      const nextParent = node.parentId;
      curId =
        nextParent !== null && nextParent !== curId && byId.has(nextParent) ? nextParent : null;
    }

    for (const visitedId of path) {
      resolved.add(visitedId);
    }
  }

  return breakIds;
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

  const cycleBreakIds = findCycleBreakNodeIds(byId);
  const roots: CategoryDTO[] = [];
  for (const node of byId.values()) {
    const parent =
      !cycleBreakIds.has(node.id) && node.parentId !== null && node.parentId !== node.id
        ? byId.get(node.parentId)
        : undefined;
    if (parent) {
      parent.children!.push(node);
    } else {
      roots.push(node);
    }
  }

  const sortRecursive = (nodes: CategoryDTO[], visited: Set<number>, depth: number): void => {
    nodes.sort(compareCategories);
    if (depth >= MAX_CATEGORY_TREE_DEPTH) return;
    for (const node of nodes) {
      if (visited.has(node.id)) continue;
      visited.add(node.id);
      if (node.children && node.children.length > 0) {
        sortRecursive(node.children, visited, depth + 1);
      }
    }
  };
  sortRecursive(roots, new Set(), 0);

  const aggregateCounts = (node: CategoryDTO, visited: Set<number>, depth: number): number => {
    if (visited.has(node.id)) return 0;
    visited.add(node.id);
    let total = node.postCount;
    if (depth < MAX_CATEGORY_TREE_DEPTH) {
      for (const child of node.children ?? []) {
        total += aggregateCounts(child, visited, depth + 1);
      }
    }
    node.postCount = total;
    return total;
  };
  const aggregateVisited = new Set<number>();
  for (const root of roots) {
    aggregateCounts(root, aggregateVisited, 0);
  }

  const flat: CategoryDTO[] = [];
  const collectFlat = (nodes: CategoryDTO[], visited: Set<number>, depth: number): void => {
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
      if (depth < MAX_CATEGORY_TREE_DEPTH && node.children?.length) {
        collectFlat(node.children, visited, depth + 1);
      }
    }
  };
  collectFlat(roots, new Set(), 0);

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
  let depth = 0;
  while (parentId !== null && !visited.has(parentId) && depth < MAX_CATEGORY_TREE_DEPTH) {
    visited.add(parentId);
    const parent = byId.get(parentId);
    if (!parent) break;
    ancestors.unshift({ id: parent.id, slug: parent.slug, name: parent.name });
    parentId = parent.parentId;
    depth += 1;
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
  const queue: Array<{ id: number; depth: number }> = [{ id: categoryId, depth: 0 }];
  for (let head = 0; head < queue.length; head++) {
    const { id: cur, depth } = queue[head]!;
    if (visited.has(cur)) continue;
    visited.add(cur);
    result.push(cur);
    if (depth >= MAX_CATEGORY_TREE_DEPTH) continue;
    for (const childId of childrenByParent.get(cur) ?? []) {
      if (!visited.has(childId)) queue.push({ id: childId, depth: depth + 1 });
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
  const byId = new Map(categories.map((c) => [c.id, c]));
  const visited = new Set<number>();
  let curId: number | null = nextParentId;
  let steps = 0;
  while (curId !== null && !visited.has(curId) && steps <= categories.length) {
    if (curId === categoryId) return true;
    visited.add(curId);
    const node = byId.get(curId);
    if (!node) break;
    curId = node.parentId;
    steps += 1;
  }
  return false;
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
      if (depth < MAX_CATEGORY_TREE_DEPTH && node.children?.length) {
        walk(node.children, depth + 1);
      }
    }
  };
  walk(tree, 0);
  return result;
}

export function formatCategoryIndentLabel(name: string, depth: number): string {
  if (depth <= 0) return name;
  return `${"\u2003".repeat(Math.min(depth, 6))}↳ ${name}`;
}
