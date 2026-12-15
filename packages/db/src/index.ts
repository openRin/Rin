import type { DbTables, TableName, TableRow } from "./tables.ts";

export type { DbTables, TableName, TableRow };

export type RinDatabase = D1Database;
export type Where<T extends TableName> = Partial<DbTables[T]>;

export interface SqlQuery {
  readonly __sql: true;
  readonly text: string;
  readonly params: unknown[];
}

export function createDb(d1: D1Database): D1Database {
  return d1;
}

const IDENT_RE = /^[a-z_][a-z0-9_]*$/i;
function col(name: string): string {
  if (!IDENT_RE.test(name)) throw new Error(`Invalid SQL identifier: ${name}`);
  return name;
}

function isSqlQuery(v: unknown): v is SqlQuery {
  return typeof v === "object" && v !== null && "__sql" in v && (v as SqlQuery).__sql === true;
}

export function sql(strings: TemplateStringsArray, ...values: unknown[]): SqlQuery {
  let text = "";
  const params: unknown[] = [];
  for (let i = 0; i < strings.length; i++) {
    text += strings[i];
    if (i < values.length) {
      const val = values[i];
      if (isSqlQuery(val)) {
        text += val.text;
        params.push(...val.params);
      } else {
        text += "?";
        params.push(val);
      }
    }
  }
  return { __sql: true, text, params };
}

sql.raw = (text: string): SqlQuery => ({ __sql: true, text, params: [] });

sql.in = (values: readonly unknown[]): SqlQuery =>
  values.length === 0
    ? { __sql: true, text: "(NULL)", params: [] }
    : { __sql: true, text: `(${values.map(() => "?").join(", ")})`, params: [...values] };

sql.join = (parts: readonly SqlQuery[], sep = ", "): SqlQuery => ({
  __sql: true,
  text: parts.map((p) => p.text).join(sep),
  params: parts.flatMap((p) => p.params),
});

export function prepSql(db: D1Database, q: SqlQuery): D1PreparedStatement {
  return q.params.length > 0 ? db.prepare(q.text).bind(...q.params) : db.prepare(q.text);
}

export async function queryAll<T = Record<string, unknown>>(
  db: D1Database,
  q: SqlQuery,
): Promise<T[]> {
  const res = await prepSql(db, q).all<T>();
  return res.results ?? [];
}

export async function queryOne<T = Record<string, unknown>>(
  db: D1Database,
  q: SqlQuery,
): Promise<T | null> {
  return await prepSql(db, q).first<T>();
}

export async function execSql(db: D1Database, q: SqlQuery): Promise<D1Result<unknown>> {
  return await prepSql(db, q).run();
}

export async function dbAll<T = Record<string, unknown>>(
  db: D1Database,
  text: string,
  ...params: unknown[]
): Promise<T[]> {
  return queryAll<T>(db, { __sql: true, text, params });
}

export async function dbFirst<T = Record<string, unknown>>(
  db: D1Database,
  text: string,
  ...params: unknown[]
): Promise<T | null> {
  return queryOne<T>(db, { __sql: true, text, params });
}

export async function dbRun(
  db: D1Database,
  text: string,
  ...params: unknown[]
): Promise<D1Result<unknown>> {
  return execSql(db, { __sql: true, text, params });
}

function buildWhere<T extends TableName>(where: Where<T>): { clause: string; params: unknown[] } {
  const parts: string[] = [];
  const params: unknown[] = [];
  for (const [k, v] of Object.entries(where)) {
    if (v === undefined) continue;
    if (v === null) {
      parts.push(`${col(k)} IS NULL`);
    } else {
      parts.push(`${col(k)} = ?`);
      params.push(v);
    }
  }
  return { clause: parts.join(" AND "), params };
}

export async function findOne<T extends TableName>(
  db: D1Database,
  table: T,
  where: Where<T>,
): Promise<TableRow<T> | null> {
  const { clause, params } = buildWhere(where);
  const text = clause
    ? `SELECT * FROM ${col(table)} WHERE ${clause} LIMIT 1`
    : `SELECT * FROM ${col(table)} LIMIT 1`;
  return queryOne<TableRow<T>>(db, { __sql: true, text, params });
}

export async function findMany<T extends TableName>(
  db: D1Database,
  table: T,
  opts?: { where?: Where<T>; orderBy?: string; limit?: number; offset?: number },
): Promise<TableRow<T>[]> {
  const { clause, params } = opts?.where ? buildWhere(opts.where) : { clause: "", params: [] };
  let text = `SELECT * FROM ${col(table)}`;
  if (clause) text += ` WHERE ${clause}`;
  if (opts?.orderBy) text += ` ORDER BY ${opts.orderBy}`;
  if (opts?.limit !== undefined) {
    text += " LIMIT ?";
    params.push(opts.limit);
  }
  if (opts?.offset !== undefined) {
    text += " OFFSET ?";
    params.push(opts.offset);
  }
  return queryAll<TableRow<T>>(db, { __sql: true, text, params });
}

export function prepInsert<T extends TableName>(
  db: D1Database,
  table: T,
  values: Partial<DbTables[T]>,
  opts?: { onConflict?: string; returning?: boolean },
): D1PreparedStatement {
  const entries = Object.entries(values).filter(([, v]) => v !== undefined);
  if (entries.length === 0) throw new Error(`prepInsert(${table}): empty values`);
  const cols = entries.map(([k]) => col(k)).join(", ");
  const placeholders = entries.map(() => "?").join(", ");
  const params = entries.map(([, v]) => v);
  let text = `INSERT INTO ${col(table)} (${cols}) VALUES (${placeholders})`;
  if (opts?.onConflict) text += ` ON CONFLICT ${opts.onConflict}`;
  if (opts?.returning) text += " RETURNING *";
  return prepSql(db, { __sql: true, text, params });
}

export async function insertRow<T extends TableName>(
  db: D1Database,
  table: T,
  values: Partial<DbTables[T]>,
  opts?: { onConflict?: string },
): Promise<TableRow<T>> {
  const row = await prepInsert(db, table, values, { ...opts, returning: true }).first<
    TableRow<T>
  >();
  if (!row) throw new Error(`insertRow(${table}): no row returned`);
  return row;
}

export function prepUpdate<T extends TableName>(
  db: D1Database,
  table: T,
  patch: Partial<DbTables[T]>,
  where: Where<T>,
  opts?: { returning?: boolean },
): D1PreparedStatement {
  const sets = Object.entries(patch).filter(([, v]) => v !== undefined);
  if (sets.length === 0) throw new Error(`prepUpdate(${table}): empty patch`);
  const { clause, params: whereParams } = buildWhere(where);
  if (!clause) throw new Error(`prepUpdate(${table}): empty where`);
  const setSql = sets.map(([k]) => `${col(k)} = ?`).join(", ");
  const params = [...sets.map(([, v]) => v), ...whereParams];
  let text = `UPDATE ${col(table)} SET ${setSql} WHERE ${clause}`;
  if (opts?.returning) text += " RETURNING *";
  return prepSql(db, { __sql: true, text, params });
}

export async function updateRow<T extends TableName>(
  db: D1Database,
  table: T,
  patch: Partial<DbTables[T]>,
  where: Where<T>,
): Promise<TableRow<T> | null> {
  return await prepUpdate(db, table, patch, where, { returning: true }).first<TableRow<T>>();
}

export function prepDelete<T extends TableName>(
  db: D1Database,
  table: T,
  where: Where<T>,
  opts?: { returning?: boolean },
): D1PreparedStatement {
  const { clause, params } = buildWhere(where);
  if (!clause) throw new Error(`prepDelete(${table}): empty where`);
  let text = `DELETE FROM ${col(table)} WHERE ${clause}`;
  if (opts?.returning) text += " RETURNING *";
  return prepSql(db, { __sql: true, text, params });
}

export async function deleteRow<T extends TableName>(
  db: D1Database,
  table: T,
  where: Where<T>,
): Promise<TableRow<T> | null> {
  return await prepDelete(db, table, where, { returning: true }).first<TableRow<T>>();
}
