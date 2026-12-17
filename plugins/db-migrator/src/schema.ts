import { DB_MIGRATOR_JOB_KEY, DB_MIGRATOR_PROBE_KEY, type DbMigrationTablePlan } from "./types.ts";

interface SqliteMasterRow {
  type: "table" | "index" | "view" | "trigger";
  name: string;
  tbl_name: string;
  sql: string | null;
}

const FTS5_SHADOW_SUFFIX_RE = /_(data|idx|content|docsize|config)$/;
const IGNORED_TABLE_PREFIXES = ["sqlite_", "_cf_"];

export function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function isIgnoredObjectName(name: string): boolean {
  return IGNORED_TABLE_PREFIXES.some((prefix) => name.startsWith(prefix));
}

function normalizeCreateDdl(type: SqliteMasterRow["type"], sql: string): string {
  const trimmed = sql.trim();
  if (type === "table") {
    if (/^CREATE\s+VIRTUAL\s+TABLE\s+/i.test(trimmed)) {
      return trimmed.replace(
        /^CREATE\s+VIRTUAL\s+TABLE\s+(?!IF\s+NOT\s+EXISTS\b)/i,
        "CREATE VIRTUAL TABLE IF NOT EXISTS ",
      );
    }
    return trimmed.replace(
      /^CREATE\s+TABLE\s+(?!IF\s+NOT\s+EXISTS\b)/i,
      "CREATE TABLE IF NOT EXISTS ",
    );
  }
  if (type === "index") {
    return trimmed.replace(
      /^CREATE\s+(UNIQUE\s+)?INDEX\s+(?!IF\s+NOT\s+EXISTS\b)/i,
      "CREATE $1INDEX IF NOT EXISTS ",
    );
  }
  if (type === "view") {
    return trimmed.replace(
      /^CREATE\s+VIEW\s+(?!IF\s+NOT\s+EXISTS\b)/i,
      "CREATE VIEW IF NOT EXISTS ",
    );
  }
  return trimmed.replace(
    /^CREATE\s+TRIGGER\s+(?!IF\s+NOT\s+EXISTS\b)/i,
    "CREATE TRIGGER IF NOT EXISTS ",
  );
}

function isVirtualFtsTableSql(sql: string | null): boolean {
  return Boolean(sql && /^CREATE\s+VIRTUAL\s+TABLE\b/i.test(sql.trim()));
}

function topoSortTables(
  tables: readonly string[],
  deps: ReadonlyMap<string, ReadonlySet<string>>,
): string[] {
  const tableSet = new Set(tables);
  const inDegree = new Map<string, number>();
  const children = new Map<string, string[]>();

  for (const t of tables) {
    inDegree.set(t, 0);
    children.set(t, []);
  }

  for (const t of tables) {
    const parents = deps.get(t);
    if (!parents) continue;
    for (const parent of parents) {
      if (parent === t || !tableSet.has(parent)) continue;
      inDegree.set(t, (inDegree.get(t) ?? 0) + 1);
      children.get(parent)!.push(t);
    }
  }

  const queue = tables.filter((t) => (inDegree.get(t) ?? 0) === 0).sort();
  const sorted: string[] = [];

  while (queue.length > 0) {
    const current = queue.shift()!;
    sorted.push(current);
    for (const child of children.get(current) ?? []) {
      const nextDeg = (inDegree.get(child) ?? 0) - 1;
      inDegree.set(child, nextDeg);
      if (nextDeg === 0) {
        queue.push(child);
        queue.sort();
      }
    }
  }

  // Deterministic fallback for any cyclic references
  for (const t of [...tables].sort()) {
    if (!sorted.includes(t)) {
      sorted.push(t);
    }
  }
  return sorted;
}

export function prepareCountTableRows(db: D1Database, tableName: string): D1PreparedStatement {
  if (tableName === "site_settings") {
    return db
      .prepare("SELECT COUNT(*) AS cnt FROM site_settings WHERE key NOT IN (?, ?)")
      .bind(DB_MIGRATOR_JOB_KEY, DB_MIGRATOR_PROBE_KEY);
  }
  return db.prepare(`SELECT COUNT(*) AS cnt FROM ${quoteIdent(tableName)}`);
}

export async function countTableRows(db: D1Database, tableName: string): Promise<number> {
  const row = await prepareCountTableRows(db, tableName).first<{ cnt?: number }>();
  return Number(row?.cnt ?? 0);
}

export async function summarizeBinding(
  db: D1Database,
): Promise<{ tableCount: number; totalRows: number }> {
  const master = await db
    .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table'")
    .all<{ name: string; sql: string | null }>();
  const rows = master.results ?? [];
  const ftsTables = new Set(rows.filter((r) => isVirtualFtsTableSql(r.sql)).map((r) => r.name));
  const userTables = rows
    .map((r) => r.name)
    .filter((name) => {
      if (isIgnoredObjectName(name)) return false;
      const shadowMatch = name.match(FTS5_SHADOW_SUFFIX_RE);
      if (shadowMatch) {
        const base = name.slice(0, shadowMatch.index);
        if (ftsTables.has(base)) return false;
      }
      return true;
    });

  let totalRows = 0;
  if (userTables.length > 0) {
    try {
      const batchRes = await db.batch<{ cnt?: number }>(
        userTables.map((tbl) => prepareCountTableRows(db, tbl)),
      );
      for (const res of batchRes) {
        totalRows += Number(res.results?.[0]?.cnt ?? 0);
      }
    } catch {
      for (const tbl of userTables) {
        totalRows += await countTableRows(db, tbl).catch(() => 0);
      }
    }
  }
  return { tableCount: userTables.length, totalRows };
}

export interface IntrospectedDatabase {
  tables: DbMigrationTablePlan[];
  ddlStatements: string[];
  dropStatements: string[];
  totalRows: number;
}

export async function introspectDatabase(db: D1Database): Promise<IntrospectedDatabase> {
  const masterRes = await db
    .prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL")
    .all<SqliteMasterRow>();
  const objects = (masterRes.results ?? []).filter(
    (o) => !isIgnoredObjectName(o.name) && !isIgnoredObjectName(o.tbl_name),
  );

  const virtualFtsNames = new Set(
    objects.filter((o) => o.type === "table" && isVirtualFtsTableSql(o.sql)).map((o) => o.name),
  );

  const isShadowTable = (name: string): boolean => {
    const match = name.match(FTS5_SHADOW_SUFFIX_RE);
    if (!match) return false;
    return virtualFtsNames.has(name.slice(0, match.index));
  };

  const tableObjects = objects.filter((o) => o.type === "table" && !isShadowTable(o.name));
  const regularTableNames = tableObjects
    .filter((o) => !virtualFtsNames.has(o.name))
    .map((o) => o.name);
  const virtualTableNames = tableObjects
    .filter((o) => virtualFtsNames.has(o.name))
    .map((o) => o.name)
    .sort();

  const fkDeps = new Map<string, Set<string>>();
  if (regularTableNames.length > 0) {
    const fkBatch = await db
      .batch<{ table: string }>(
        regularTableNames.map((tbl) => db.prepare(`PRAGMA foreign_key_list(${quoteIdent(tbl)})`)),
      )
      .catch(() => null);
    for (let i = 0; i < regularTableNames.length; i += 1) {
      const tbl = regularTableNames[i]!;
      const parents = new Set<string>();
      for (const fk of fkBatch?.[i]?.results ?? []) {
        if (fk.table) parents.add(fk.table);
      }
      fkDeps.set(tbl, parents);
    }
  }

  const orderedRegular = topoSortTables(regularTableNames, fkDeps);
  const orderedAllTables = [...orderedRegular, ...virtualTableNames];
  const tableSqlByName = new Map(tableObjects.map((o) => [o.name, o.sql!]));

  const tables: DbMigrationTablePlan[] = [];
  let totalRows = 0;

  if (orderedAllTables.length > 0) {
    const metaStmts: D1PreparedStatement[] = [];
    for (const tbl of orderedAllTables) {
      metaStmts.push(db.prepare(`PRAGMA table_info(${quoteIdent(tbl)})`));
      metaStmts.push(prepareCountTableRows(db, tbl));
    }
    const metaResults = await db.batch(metaStmts);

    for (let i = 0; i < orderedAllTables.length; i += 1) {
      const tbl = orderedAllTables[i]!;
      const infoRes = metaResults[i * 2] as D1Result<{ name: string }> | undefined;
      const countRes = metaResults[i * 2 + 1] as D1Result<{ cnt?: number }> | undefined;
      const columns = (infoRes?.results ?? []).map((c) => c.name).filter(Boolean);
      const isVirtualFts = virtualFtsNames.has(tbl);
      const hasRowId = isVirtualFts || !/\bWITHOUT\s+ROWID\b/i.test(tableSqlByName.get(tbl) ?? "");
      const sourceRows = Number(countRes?.results?.[0]?.cnt ?? 0);
      totalRows += sourceRows;
      tables.push({
        name: tbl,
        columns,
        hasRowId,
        isVirtualFts,
        sourceRows,
      });
    }
  }

  const ddlStatements: string[] = [];
  for (const tbl of orderedAllTables) {
    const sql = tableSqlByName.get(tbl);
    if (sql) {
      ddlStatements.push(normalizeCreateDdl("table", sql));
    }
  }
  for (const obj of objects) {
    if (obj.type === "table" || isShadowTable(obj.tbl_name)) continue;
    if (obj.sql) {
      ddlStatements.push(normalizeCreateDdl(obj.type, obj.sql));
    }
  }

  const dropStatements: string[] = [];
  for (const obj of objects) {
    if (obj.type === "view") {
      dropStatements.push(`DROP VIEW IF EXISTS ${quoteIdent(obj.name)}`);
    } else if (obj.type === "trigger") {
      dropStatements.push(`DROP TRIGGER IF EXISTS ${quoteIdent(obj.name)}`);
    }
  }
  for (const tbl of [...virtualTableNames].reverse()) {
    dropStatements.push(`DROP TABLE IF EXISTS ${quoteIdent(tbl)}`);
  }
  for (const tbl of [...orderedRegular].reverse()) {
    dropStatements.push(`DROP TABLE IF EXISTS ${quoteIdent(tbl)}`);
  }

  return {
    tables,
    ddlStatements,
    dropStatements,
    totalRows,
  };
}
