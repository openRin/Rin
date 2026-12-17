export interface PluginKvStoreLike {
  get<T = unknown>(key: string): Promise<T | null>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  list(prefix?: string): Promise<Array<{ key: string; value: unknown; updatedAt: string }>>;
}

/**
 * Kernel infrastructure tables that no plugin may claim or drop.
 * Foundation blog tables (auth, entries, media) belong to their respective plugins.
 */
export const CORE_HOST_TABLES: ReadonlySet<string> = new Set([
  "site_settings",
  "d1_migrations",
  "plugin_kv",
  "plugin_tables",
]);

const SAFE_TABLE_IDENT_RE = /^[a-z_][a-z0-9_]*$/i;

function escapeLikePrefix(prefix: string): string {
  return prefix.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export function normalizePluginTablePrefix(pluginId: string): string {
  return `plugin_${pluginId.replaceAll("-", "_")}_`;
}

export function validatePluginTableName(pluginId: string, name: string): string {
  const prefix = normalizePluginTablePrefix(pluginId);
  const full = name.startsWith(prefix) ? name : `${prefix}${name}`;
  if (!SAFE_TABLE_IDENT_RE.test(full) || CORE_HOST_TABLES.has(full)) {
    throw new Error(`Invalid plugin table name "${full}" for plugin "${pluginId}"`);
  }
  return full;
}

export function createPluginKvStore(db: D1Database, pluginId: string): PluginKvStoreLike {
  return {
    async get<T = unknown>(key: string): Promise<T | null> {
      const row = await db
        .prepare("SELECT value_json FROM plugin_kv WHERE plugin_id = ? AND key = ? LIMIT 1")
        .bind(pluginId, key)
        .first<{ value_json?: string }>();
      if (!row?.value_json) return null;
      try {
        return JSON.parse(row.value_json) as T;
      } catch {
        return null;
      }
    },

    async set(key: string, value: unknown): Promise<void> {
      const now = new Date().toISOString();
      await db
        .prepare(
          "INSERT INTO plugin_kv (plugin_id, key, value_json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(plugin_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
        )
        .bind(pluginId, key, JSON.stringify(value ?? null), now)
        .run();
    },

    async delete(key: string): Promise<void> {
      await db
        .prepare("DELETE FROM plugin_kv WHERE plugin_id = ? AND key = ?")
        .bind(pluginId, key)
        .run();
    },

    async list(
      prefix?: string,
    ): Promise<Array<{ key: string; value: unknown; updatedAt: string }>> {
      const res = prefix
        ? await db
            .prepare(
              "SELECT key, value_json, updated_at FROM plugin_kv WHERE plugin_id = ? AND key LIKE ? ESCAPE '\\' ORDER BY key ASC",
            )
            .bind(pluginId, `${escapeLikePrefix(prefix)}%`)
            .all<{ key: string; value_json: string; updated_at: string }>()
        : await db
            .prepare(
              "SELECT key, value_json, updated_at FROM plugin_kv WHERE plugin_id = ? ORDER BY key ASC",
            )
            .bind(pluginId)
            .all<{ key: string; value_json: string; updated_at: string }>();

      return (res.results ?? []).map((row) => {
        let value: unknown = null;
        try {
          value = JSON.parse(row.value_json);
        } catch {
          value = null;
        }
        return { key: row.key, value, updatedAt: row.updated_at };
      });
    },
  };
}

export async function recordPluginOwnedTables(
  db: D1Database,
  pluginId: string,
  tables: readonly string[],
): Promise<void> {
  const valid = tables.filter((t) => SAFE_TABLE_IDENT_RE.test(t) && !CORE_HOST_TABLES.has(t));
  if (valid.length === 0) return;
  const now = new Date().toISOString();
  await db.batch(
    valid.map((tableName) =>
      db
        .prepare(
          "INSERT OR IGNORE INTO plugin_tables (plugin_id, table_name, created_at) VALUES (?, ?, ?)",
        )
        .bind(pluginId, tableName, now),
    ),
  );
}

export interface PreloadedPluginTablesData {
  readonly registeredRows?: readonly { plugin_id: string; table_name: string }[];
  readonly sqliteTables?: readonly string[];
}

export async function listAllOwnedPluginTables(
  db: D1Database,
  pluginIds: readonly string[],
  preloaded?: PreloadedPluginTablesData,
): Promise<Map<string, string[]>> {
  let registeredRows = preloaded?.registeredRows;
  let sqliteTables = preloaded?.sqliteTables;

  if (!registeredRows || !sqliteTables) {
    try {
      const [regRes, masterRes] = await db.batch([
        db.prepare("SELECT plugin_id, table_name FROM plugin_tables ORDER BY table_name ASC"),
        db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name ASC"),
      ]);
      registeredRows ??= (regRes?.results ?? []) as Array<{
        plugin_id: string;
        table_name: string;
      }>;
      sqliteTables ??= ((masterRes?.results ?? []) as Array<{ name: string }>).map((r) => r.name);
    } catch {
      registeredRows ??= [];
      try {
        const masterRes = await db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name ASC")
          .all<{ name: string }>();
        sqliteTables ??= (masterRes.results ?? []).map((r) => r.name);
      } catch {
        sqliteTables ??= [];
      }
    }
  }

  const byPlugin = new Map<string, Set<string>>();
  for (const id of pluginIds) {
    byPlugin.set(id, new Set<string>());
  }

  for (const row of registeredRows) {
    const set = byPlugin.get(row.plugin_id);
    if (!set) continue;
    if (!CORE_HOST_TABLES.has(row.table_name) && SAFE_TABLE_IDENT_RE.test(row.table_name)) {
      set.add(row.table_name);
    }
  }

  for (const id of pluginIds) {
    const set = byPlugin.get(id)!;
    const prefix = normalizePluginTablePrefix(id);
    for (const name of sqliteTables) {
      if (
        name.startsWith(prefix) &&
        !CORE_HOST_TABLES.has(name) &&
        SAFE_TABLE_IDENT_RE.test(name)
      ) {
        set.add(name);
      }
    }
  }

  const out = new Map<string, string[]>();
  for (const [id, set] of byPlugin) {
    out.set(id, [...set].sort());
  }
  return out;
}

export async function listOwnedPluginTables(db: D1Database, pluginId: string): Promise<string[]> {
  const out = new Set<string>();
  try {
    const registered = await db
      .prepare("SELECT table_name FROM plugin_tables WHERE plugin_id = ? ORDER BY table_name ASC")
      .bind(pluginId)
      .all<{ table_name: string }>();
    for (const row of registered.results ?? []) {
      if (!CORE_HOST_TABLES.has(row.table_name) && SAFE_TABLE_IDENT_RE.test(row.table_name)) {
        out.add(row.table_name);
      }
    }
  } catch {
    // plugin_tables may not exist before 0006
  }

  try {
    const prefix = normalizePluginTablePrefix(pluginId);
    const dynamic = await db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE ? ESCAPE '\\' ORDER BY name ASC",
      )
      .bind(`${escapeLikePrefix(prefix)}%`)
      .all<{ name: string }>();
    for (const row of dynamic.results ?? []) {
      if (!CORE_HOST_TABLES.has(row.name) && SAFE_TABLE_IDENT_RE.test(row.name)) {
        out.add(row.name);
      }
    }
  } catch {
    // Ignore sqlite_master query issues
  }

  return [...out];
}

export async function inspectPluginData(
  db: D1Database,
  pluginId: string,
  hasConfig: boolean,
  preloadedTableNames?: readonly string[],
): Promise<{
  pluginId: string;
  tables: Array<{ name: string; rowCount: number }>;
  kvCount: number;
  hasConfig: boolean;
  migrationNames: string[];
}> {
  const rawTableNames = preloadedTableNames ?? (await listOwnedPluginTables(db, pluginId));
  const tableNames = rawTableNames.filter(
    (name) => SAFE_TABLE_IDENT_RE.test(name) && !CORE_HOST_TABLES.has(name),
  );
  const tables: Array<{ name: string; rowCount: number }> = [];
  let kvCount = 0;
  let migrationNames: string[] = [];

  try {
    const stmts: D1PreparedStatement[] = [
      db.prepare("SELECT COUNT(*) AS cnt FROM plugin_kv WHERE plugin_id = ?").bind(pluginId),
      db
        .prepare("SELECT name FROM d1_migrations WHERE name LIKE ? ESCAPE '\\' ORDER BY id ASC")
        .bind(`plugin:${escapeLikePrefix(pluginId)}:%`),
      ...tableNames.map((name) => db.prepare(`SELECT COUNT(*) AS cnt FROM "${name}"`)),
    ];
    const results = await db.batch(stmts);
    const kvRow = (results[0]?.results?.[0] ?? null) as { cnt?: number } | null;
    kvCount = Number(kvRow?.cnt ?? 0);
    migrationNames = ((results[1]?.results ?? []) as Array<{ name: string }>).map((r) => r.name);
    for (let i = 0; i < tableNames.length; i++) {
      const row = (results[i + 2]?.results?.[0] ?? null) as { cnt?: number } | null;
      tables.push({ name: tableNames[i]!, rowCount: Number(row?.cnt ?? 0) });
    }
    return { pluginId, tables, kvCount, hasConfig, migrationNames };
  } catch {
    // Fall back to individual fault-tolerant queries if a table or metadata table is missing
  }

  for (const name of tableNames) {
    try {
      const row = await db
        .prepare(`SELECT COUNT(*) AS cnt FROM "${name}"`)
        .first<{ cnt?: number }>();
      tables.push({ name, rowCount: Number(row?.cnt ?? 0) });
    } catch {
      // Table might already be dropped
    }
  }

  try {
    const kvRow = await db
      .prepare("SELECT COUNT(*) AS cnt FROM plugin_kv WHERE plugin_id = ?")
      .bind(pluginId)
      .first<{ cnt?: number }>();
    kvCount = Number(kvRow?.cnt ?? 0);
  } catch {
    kvCount = 0;
  }

  try {
    const migRes = await db
      .prepare("SELECT name FROM d1_migrations WHERE name LIKE ? ESCAPE '\\' ORDER BY id ASC")
      .bind(`plugin:${escapeLikePrefix(pluginId)}:%`)
      .all<{ name: string }>();
    migrationNames = (migRes.results ?? []).map((r) => r.name);
  } catch {
    migrationNames = [];
  }

  return {
    pluginId,
    tables,
    kvCount,
    hasConfig,
    migrationNames,
  };
}

export interface PreloadedOrphanScanData {
  readonly pluginTablePluginIds?: readonly string[];
  readonly pluginKvPluginIds?: readonly string[];
  readonly appliedMigrationNames?: readonly string[];
}

export async function listOrphanedPluginIds(
  db: D1Database,
  knownPluginIds: ReadonlySet<string>,
  configPluginIds: readonly string[],
  preloaded?: PreloadedOrphanScanData,
): Promise<string[]> {
  const candidates = new Set<string>();
  for (const id of configPluginIds) {
    if (!knownPluginIds.has(id)) candidates.add(id);
  }
  if (preloaded?.pluginTablePluginIds) {
    for (const pid of preloaded.pluginTablePluginIds) {
      if (!knownPluginIds.has(pid)) candidates.add(pid);
    }
  } else {
    try {
      const tblRes = await db
        .prepare("SELECT DISTINCT plugin_id FROM plugin_tables")
        .all<{ plugin_id: string }>();
      for (const r of tblRes.results ?? []) {
        if (!knownPluginIds.has(r.plugin_id)) candidates.add(r.plugin_id);
      }
    } catch {
      // ignore
    }
  }

  if (preloaded?.pluginKvPluginIds) {
    for (const pid of preloaded.pluginKvPluginIds) {
      if (!knownPluginIds.has(pid)) candidates.add(pid);
    }
  } else {
    try {
      const kvRes = await db
        .prepare("SELECT DISTINCT plugin_id FROM plugin_kv")
        .all<{ plugin_id: string }>();
      for (const r of kvRes.results ?? []) {
        if (!knownPluginIds.has(r.plugin_id)) candidates.add(r.plugin_id);
      }
    } catch {
      // ignore
    }
  }

  if (preloaded?.appliedMigrationNames) {
    for (const name of preloaded.appliedMigrationNames) {
      if (!name.startsWith("plugin:")) continue;
      const pid = name.split(":")[1];
      if (pid && !knownPluginIds.has(pid)) candidates.add(pid);
    }
  } else {
    try {
      const migRes = await db
        .prepare("SELECT name FROM d1_migrations WHERE name LIKE 'plugin:%'")
        .all<{ name: string }>();
      for (const r of migRes.results ?? []) {
        const parts = r.name.split(":");
        const pid = parts[1];
        if (pid && !knownPluginIds.has(pid)) candidates.add(pid);
      }
    } catch {
      // ignore
    }
  }
  return [...candidates].sort();
}

export async function purgePluginStorage(
  db: D1Database,
  pluginId: string,
): Promise<{
  droppedTables: string[];
  deletedKvRows: number;
  clearedMigrations: number;
}> {
  const tableNames = await listOwnedPluginTables(db, pluginId);
  const droppedTables: string[] = [];

  let remaining = tableNames.filter(
    (name) => !CORE_HOST_TABLES.has(name) && SAFE_TABLE_IDENT_RE.test(name),
  );
  // Multi-pass drop to handle child->parent FK ordering without relying on caller order
  while (remaining.length > 0) {
    const failed: string[] = [];
    for (const name of remaining) {
      try {
        await db.prepare(`DROP TABLE IF EXISTS "${name}"`).run();
        droppedTables.push(name);
      } catch {
        failed.push(name);
      }
    }
    if (failed.length === remaining.length) break;
    remaining = failed;
  }

  let deletedKvRows = 0;
  try {
    const delKv = await db
      .prepare("DELETE FROM plugin_kv WHERE plugin_id = ? RETURNING 1")
      .bind(pluginId)
      .all();
    deletedKvRows = delKv.results?.length ?? 0;
  } catch {
    // ignore
  }

  try {
    await db.prepare("DELETE FROM plugin_tables WHERE plugin_id = ?").bind(pluginId).run();
  } catch {
    // ignore
  }

  let clearedMigrations = 0;
  try {
    const delMig = await db
      .prepare("DELETE FROM d1_migrations WHERE name LIKE ? ESCAPE '\\' RETURNING 1")
      .bind(`plugin:${escapeLikePrefix(pluginId)}:%`)
      .all();
    clearedMigrations = delMig.results?.length ?? 0;
  } catch {
    // ignore
  }

  return {
    droppedTables,
    deletedKvRows,
    clearedMigrations,
  };
}
