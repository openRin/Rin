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
  "static_pages",
  "static_tag_index",
  "static_revalidation_queue",
]);

const SAFE_TABLE_IDENT_RE = /^[a-z_][a-z0-9_]*$/i;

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
              "SELECT key, value_json, updated_at FROM plugin_kv WHERE plugin_id = ? AND key LIKE ? ORDER BY key ASC",
            )
            .bind(pluginId, `${prefix}%`)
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
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE ? ORDER BY name ASC",
      )
      .bind(`${prefix}%`)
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
): Promise<{
  pluginId: string;
  tables: Array<{ name: string; rowCount: number }>;
  kvCount: number;
  hasConfig: boolean;
  migrationNames: string[];
}> {
  const tableNames = await listOwnedPluginTables(db, pluginId);
  const tables: Array<{ name: string; rowCount: number }> = [];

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

  let kvCount = 0;
  try {
    const kvRow = await db
      .prepare("SELECT COUNT(*) AS cnt FROM plugin_kv WHERE plugin_id = ?")
      .bind(pluginId)
      .first<{ cnt?: number }>();
    kvCount = Number(kvRow?.cnt ?? 0);
  } catch {
    kvCount = 0;
  }

  let migrationNames: string[] = [];
  try {
    const migRes = await db
      .prepare("SELECT name FROM d1_migrations WHERE name LIKE ? ORDER BY id ASC")
      .bind(`plugin:${pluginId}:%`)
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

export async function listOrphanedPluginIds(
  db: D1Database,
  knownPluginIds: ReadonlySet<string>,
  configPluginIds: readonly string[],
): Promise<string[]> {
  const candidates = new Set<string>();
  for (const id of configPluginIds) {
    if (!knownPluginIds.has(id)) candidates.add(id);
  }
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

  for (const name of tableNames) {
    if (CORE_HOST_TABLES.has(name) || !SAFE_TABLE_IDENT_RE.test(name)) continue;
    try {
      await db.prepare(`DROP TABLE IF EXISTS "${name}"`).run();
      droppedTables.push(name);
    } catch {
      // Best-effort drop
    }
  }

  let deletedKvRows = 0;
  try {
    const cntRow = await db
      .prepare("SELECT COUNT(*) AS cnt FROM plugin_kv WHERE plugin_id = ?")
      .bind(pluginId)
      .first<{ cnt?: number }>();
    deletedKvRows = Number(cntRow?.cnt ?? 0);
    await db.prepare("DELETE FROM plugin_kv WHERE plugin_id = ?").bind(pluginId).run();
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
    const migRow = await db
      .prepare("SELECT COUNT(*) AS cnt FROM d1_migrations WHERE name LIKE ?")
      .bind(`plugin:${pluginId}:%`)
      .first<{ cnt?: number }>();
    clearedMigrations = Number(migRow?.cnt ?? 0);
    await db
      .prepare("DELETE FROM d1_migrations WHERE name LIKE ?")
      .bind(`plugin:${pluginId}:%`)
      .run();
  } catch {
    // ignore
  }

  return {
    droppedTables,
    deletedKvRows,
    clearedMigrations,
  };
}
