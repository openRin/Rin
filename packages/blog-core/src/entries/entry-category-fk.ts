import { isMissingPinnedAtColumnError } from "../fast-reader/entry-rows.ts";

export const KNOWN_ENTRY_CATEGORY_INDEXES = [
  "entries_category_idx",
  "entries_category_public_feed_idx",
  "entries_category_lookup_idx",
] as const;

const SAFE_IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

type PreparedStmtLike = {
  bind(...values: unknown[]): PreparedStmtLike;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
  run(): Promise<unknown>;
};

export type CategoryFkDbLike = {
  prepare(query: string): PreparedStmtLike;
};

export function isMissingCategoriesTableFkError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /no such table:\s*(?:main\.)?categories\b/i.test(msg);
}

/**
 * Drops known and dynamically discovered `entries.category_id` indexes and
 * removes the `category_id` column from `entries`. Safe to call when the column
 * or indexes are already absent.
 */
export async function dropEntriesCategoryColumn(db: CategoryFkDbLike): Promise<boolean> {
  const indexNames = new Set<string>(KNOWN_ENTRY_CATEGORY_INDEXES);
  const discovered = await db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'entries' AND sql LIKE '%category_id%'",
    )
    .all<{ name?: string }>();
  for (const row of discovered.results ?? []) {
    if (typeof row.name === "string" && SAFE_IDENT_RE.test(row.name)) {
      indexNames.add(row.name);
    }
  }

  for (const indexName of indexNames) {
    if (SAFE_IDENT_RE.test(indexName)) {
      await db.prepare(`DROP INDEX IF EXISTS "${indexName}"`).run();
    }
  }

  try {
    await db.prepare("ALTER TABLE entries DROP COLUMN category_id").run();
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/no such (?:column|table)/i.test(msg)) {
      return false;
    }
    throw err;
  }
}

/**
 * Repairs legacy databases where `categories` was dropped while `entries` still
 * carries a cross-table `category_id ... REFERENCES categories(...)` foreign key.
 * Returns `false` without mutating the schema whenever `categories` exists.
 */
export async function repairDanglingCategoryForeignKey(db: CategoryFkDbLike): Promise<boolean> {
  const categoriesTable = await db
    .prepare(
      "SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'categories' LIMIT 1",
    )
    .first<{ found?: number }>();
  if (categoriesTable) {
    return false;
  }

  const entriesTable = await db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'entries' LIMIT 1")
    .first<{ sql?: string }>();
  const ddl = entriesTable?.sql;
  if (!ddl || !/\bcategory_id\b/i.test(ddl) || !/\bREFERENCES\s+["'`[]?categories\b/i.test(ddl)) {
    return false;
  }

  return dropEntriesCategoryColumn(db);
}

/**
 * Retries an entry write after repairing a dangling `entries.category_id` FK
 * and/or stripping `pinned_at` on legacy schemas.
 */
export async function runEntryWriteWithSchemaFallback<T>(
  rawDb: CategoryFkDbLike | undefined,
  exec: (includePinnedAt: boolean) => Promise<T>,
  onError?: (err: unknown) => never,
): Promise<T> {
  let includePinnedAt = true;
  let repairedCategoryFk = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await exec(includePinnedAt);
    } catch (err) {
      if (!repairedCategoryFk && rawDb && isMissingCategoriesTableFkError(err)) {
        repairedCategoryFk = true;
        if (await repairDanglingCategoryForeignKey(rawDb)) {
          continue;
        }
      }
      if (includePinnedAt && isMissingPinnedAtColumnError(err)) {
        includePinnedAt = false;
        continue;
      }
      if (onError) onError(err);
      throw err;
    }
  }
  throw new Error("Exhausted entry write schema fallback retries");
}
