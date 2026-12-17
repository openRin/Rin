import type { EdgeD1Driver } from "./drivers/d1-driver.ts";

export const SENSITIVE_TABLES: ReadonlySet<string> = new Set([
  "users",
  "oauth_accounts",
  "sessions",
  "api_tokens",
  "site_settings",
  "kernel_settings",
  "d1_migrations",
  "plugin_kv",
  "plugin_tables",
  "static_pages",
  "static_tag_index",
  "static_revalidation_queue",
]);

const SAFE_IDENT_RE = /^[a-z_][a-z0-9_]*$/;

export function assertSafeIdent(name: string, label = "identifier"): string {
  if (!SAFE_IDENT_RE.test(name)) {
    throw new Error(`Invalid SQL ${label}: "${name}"`);
  }
  return name;
}

function escapeLike(raw: string): string {
  return raw.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

export async function assertOwnedD1Table(
  db: EdgeD1Driver,
  pluginId: string,
  table: string,
  protectedTables?: ReadonlySet<string>,
): Promise<string> {
  assertSafeIdent(table, "table");
  if (SENSITIVE_TABLES.has(table) || protectedTables?.has(table)) {
    throw new Error(`Access denied: table "${table}" is protected`);
  }
  const owned = await db.isTableOwnedBy(pluginId, table);
  if (!owned) {
    throw new Error(`Access denied: table "${table}" is not owned by plugin "${pluginId}"`);
  }
  return table;
}

export interface D1ResourceSourceConfig {
  readonly kind: "d1-table";
  readonly table: string;
  readonly primaryKey?: string;
  readonly defaultSort?: { readonly field: string; readonly dir: "asc" | "desc" };
}

export async function queryD1ResourceList(
  db: EdgeD1Driver,
  pluginId: string,
  source: D1ResourceSourceConfig,
  allowedSelectCols: readonly string[],
  searchableCols: readonly string[],
  allowedFilterCols: ReadonlySet<string>,
  query: {
    page: number;
    pageSize: number;
    q?: string;
    sort?: string;
    dir?: "asc" | "desc";
    filters: Record<string, string>;
  },
  protectedTables?: ReadonlySet<string>,
): Promise<{ items: Record<string, unknown>[]; total: number }> {
  const table = await assertOwnedD1Table(db, pluginId, source.table, protectedTables);
  const pk = assertSafeIdent(source.primaryKey ?? "id", "primaryKey");
  const selectCols = [...new Set([pk, ...allowedSelectCols])].map(
    (c) => `"${assertSafeIdent(c, "column")}"`,
  );

  const whereParts: string[] = [];
  const params: unknown[] = [];

  for (const [k, v] of Object.entries(query.filters)) {
    if (!allowedFilterCols.has(k) || v === "") continue;
    assertSafeIdent(k, "filter");
    whereParts.push(`"${k}" = ?`);
    params.push(v);
  }

  if (query.q && searchableCols.length > 0) {
    const like = `%${escapeLike(query.q)}%`;
    const orParts = searchableCols.map((c) => {
      assertSafeIdent(c, "searchColumn");
      params.push(like);
      return `CAST("${c}" AS TEXT) LIKE ? ESCAPE '\\'`;
    });
    whereParts.push(`(${orParts.join(" OR ")})`);
  }

  const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(" AND ")}` : "";
  const sortField =
    query.sort && allowedSelectCols.includes(query.sort)
      ? assertSafeIdent(query.sort, "sort")
      : assertSafeIdent(source.defaultSort?.field ?? pk, "sort");
  const sortDir = (query.dir ?? source.defaultSort?.dir ?? "desc") === "asc" ? "ASC" : "DESC";

  const offset = (Math.max(1, query.page) - 1) * query.pageSize;
  const [countRes, listRes] = await db.batch<Record<string, unknown>>([
    db.prepare(`SELECT COUNT(*) AS total FROM "${table}" ${whereSql}`).bind(...params),
    db
      .prepare(
        `SELECT ${selectCols.join(", ")} FROM "${table}" ${whereSql} ORDER BY "${sortField}" ${sortDir} LIMIT ? OFFSET ?`,
      )
      .bind(...params, query.pageSize, offset),
  ]);
  const countRow = (countRes?.results?.[0] ?? null) as { total?: number } | null;
  const total = Number(countRow?.total ?? 0);
  const items = listRes?.results ?? [];
  return { items, total };
}

export async function insertD1ResourceRow(
  db: EdgeD1Driver,
  pluginId: string,
  source: D1ResourceSourceConfig,
  data: Record<string, unknown>,
  allowedWriteCols: ReadonlySet<string>,
  protectedTables?: ReadonlySet<string>,
): Promise<Record<string, unknown>> {
  const table = await assertOwnedD1Table(db, pluginId, source.table, protectedTables);
  const cols: string[] = [];
  const vals: unknown[] = [];

  for (const [k, v] of Object.entries(data)) {
    if (!allowedWriteCols.has(k)) continue;
    cols.push(`"${assertSafeIdent(k, "column")}"`);
    vals.push(v);
  }
  if (cols.length === 0) {
    throw new Error("No writable fields provided");
  }

  const placeholders = cols.map(() => "?").join(", ");
  const inserted = await db.first<Record<string, unknown>>(
    `INSERT INTO "${table}" (${cols.join(", ")}) VALUES (${placeholders}) RETURNING *`,
    vals,
  );
  return inserted ?? data;
}

export async function updateD1ResourceRow(
  db: EdgeD1Driver,
  pluginId: string,
  source: D1ResourceSourceConfig,
  rowId: string,
  data: Record<string, unknown>,
  allowedWriteCols: ReadonlySet<string>,
  protectedTables?: ReadonlySet<string>,
): Promise<Record<string, unknown> | null> {
  const table = await assertOwnedD1Table(db, pluginId, source.table, protectedTables);
  const pk = assertSafeIdent(source.primaryKey ?? "id", "primaryKey");
  const sets: string[] = [];
  const vals: unknown[] = [];

  for (const [k, v] of Object.entries(data)) {
    if (!allowedWriteCols.has(k)) continue;
    sets.push(`"${assertSafeIdent(k, "column")}" = ?`);
    vals.push(v);
  }
  if (sets.length === 0) {
    throw new Error("No writable fields provided");
  }

  return db.first<Record<string, unknown>>(
    `UPDATE "${table}" SET ${sets.join(", ")} WHERE "${pk}" = ? RETURNING *`,
    [...vals, rowId],
  );
}

export async function deleteD1ResourceRow(
  db: EdgeD1Driver,
  pluginId: string,
  source: D1ResourceSourceConfig,
  rowId: string,
  protectedTables?: ReadonlySet<string>,
): Promise<boolean> {
  const table = await assertOwnedD1Table(db, pluginId, source.table, protectedTables);
  const pk = assertSafeIdent(source.primaryKey ?? "id", "primaryKey");
  const res = await db.exec(`DELETE FROM "${table}" WHERE "${pk}" = ?`, [rowId]);
  return Number(res.meta?.changes ?? 0) > 0;
}
