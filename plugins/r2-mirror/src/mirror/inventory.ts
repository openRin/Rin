import type { PublicSiteConfig, R2CacheConfig } from "@openrin/contracts";
import { localizedPaths, paginated, publicPathToR2Key, r2KeyToPublicPath } from "./paths.ts";
import { cacheConfigQuery, parseCacheConfig } from "./storage.ts";
import { PUBLISHED_SQL, type PublishedEntryRow } from "./types.ts";

interface TagRow {
  slug: string;
  cnt: number;
  id: number;
  touched: number;
}

const entriesSql = (
  categories: boolean,
) => `SELECT id, slug, type, listed, published_at, updated_at${categories ? ", category_id" : ""} FROM entries
  WHERE id > ? AND ${PUBLISHED_SQL} ORDER BY id ASC LIMIT ?`;
const tagsSql = `SELECT t.id, t.slug, COUNT(*) AS cnt,
  MAX(e.id IN (SELECT value FROM json_each(?))) AS touched FROM tags t
  CROSS JOIN entry_tags et ON et.tag_id = t.id CROSS JOIN entries e ON e.id = et.entry_id
  WHERE e.type = 'post' AND e.listed = 1 AND ${PUBLISHED_SQL} GROUP BY t.slug`;

export async function loadInventory(
  db: D1Database,
  site: PublicSiteConfig,
  size: number,
  targets: Set<string>,
  cache?: R2CacheConfig,
) {
  const modules: Record<string, boolean> = { ...site.modules, tags: site.modules.tags !== false };
  // Retry only when an optional plugin table is absent. Keep the remaining reads batched.
  for (;;) {
    try {
      const query = entriesSql(Boolean(modules.categories));
      const statements = [db.prepare(query).bind(0, size)];
      const add = (sql: string) => statements.push(db.prepare(sql)) - 1;
      const ids = [...targets]
        .filter((tag) => tag.startsWith("entry:"))
        .map((tag) => Number(tag.slice(6)));
      const tags = modules.tags
        ? statements.push(db.prepare(tagsSql).bind(JSON.stringify(ids))) - 1
        : -1;
      const moments = modules.moments ? add("SELECT COUNT(*) AS cnt FROM moments") : -1;
      const categories = modules.categories
        ? add("SELECT id, parent_id, slug FROM categories")
        : -1;
      if (!cache) statements.push(cacheConfigQuery(db));
      const batch = await db.batch(statements);
      const rows = <T>(index: number) => (batch[index]?.results ?? []) as T[];
      const entries = rows<PublishedEntryRow>(0);
      let lastSize = entries.length;
      while (lastSize === size) {
        const cursor = entries[entries.length - 1]!.id;
        const next = await db.prepare(query).bind(cursor, size).all<PublishedEntryRow>();
        entries.push(...next.results);
        lastSize = next.results.length;
      }
      return {
        entries,
        modules,
        tags: rows<TagRow>(tags),
        moments: rows<{ cnt: number }>(moments)[0]?.cnt ?? 0,
        categories: rows<{ id: number; parent_id: number | null; slug: string }>(categories),
        r2Cache:
          cache ??
          parseCacheConfig(rows<{ value_json: string }>(statements.length - 1)[0]?.value_json),
      };
    } catch (err) {
      const table = /no such table: (?:main\.)?(entry_tags|tags|moments|categories)\b/i.exec(
        String(err),
      )?.[1];
      const name = /no such column: category_id\b/i.test(String(err))
        ? "categories"
        : table === "entry_tags"
          ? "tags"
          : table;
      if (!name || !modules[name]) throw err;
      modules[name] = false;
    }
  }
}

export function archivePaths(
  rows: Awaited<ReturnType<typeof loadInventory>>,
  site: PublicSiteConfig,
  targets: Set<string>,
  affected: Set<string>,
) {
  const oldArchives = new Set(
    [...affected].map((key) => r2KeyToPublicPath(key).replace(/\/page\/\d+$/, "")),
  );
  const paths: string[] = [];
  const add = (base: string, count: number, touched: boolean) => {
    const pages = localizedPaths(
      site.i18n.enabledLocales,
      site.i18n.defaultLocale,
      paginated(base, count, site.pageSize),
    );
    paths.push(...pages);
    // Old membership hits can be on a later page that just disappeared.
    if (touched || pages.some((path) => oldArchives.has(path))) {
      for (const path of pages) affected.add(publicPathToR2Key(path));
    }
  };
  for (const tag of rows.tags) {
    add(`/tags/${tag.slug}`, tag.cnt, Boolean(tag.touched) || targets.has(`tag:${tag.id}`));
  }
  const nodes = new Map(
    rows.categories.map((row) => [
      row.id,
      {
        ...row,
        count: 0,
        touched: targets.has(`category:${row.id}`),
      },
    ]),
  );
  // Match the SSR descendant query's depth cap, including nested archive counts.
  for (const entry of rows.entries) {
    if (!entry.category_id || entry.type !== "post" || !entry.listed) continue;
    let node = nodes.get(entry.category_id);
    for (let depth = 0; node && depth <= 32; depth++) {
      node.count++;
      node.touched ||= targets.has(`entry:${entry.id}`);
      node = node.parent_id ? nodes.get(node.parent_id) : undefined;
    }
  }
  for (const node of nodes.values()) add(`/categories/${node.slug}`, node.count, node.touched);
  return paths;
}
