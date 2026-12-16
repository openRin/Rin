import { SETTING_KEYS } from "./settings.ts";

export async function upsertSiteSetting(
  db: D1Database,
  key: string,
  value: unknown,
  isPublic: boolean,
): Promise<void> {
  const valueJson = JSON.stringify(value);
  const nowIso = new Date().toISOString();
  await db
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, ?, ?) " +
        "ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, is_public = excluded.is_public, updated_at = excluded.updated_at",
    )
    .bind(key, valueJson, isPublic ? 1 : 0, nowIso)
    .run();
}

export async function readSetting<T>(db: D1Database, key: string, fallback: T): Promise<T> {
  try {
    const row = await db
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(key)
      .first<{ value_json?: string }>();
    if (!row?.value_json) {
      return fallback;
    }
    return JSON.parse(row.value_json) as T;
  } catch {
    return fallback;
  }
}

export async function bumpCacheEpoch(db: D1Database): Promise<number> {
  const result = await db
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, '2', 1, ?) " +
        "ON CONFLICT(key) DO UPDATE SET value_json = CAST(COALESCE(CAST(site_settings.value_json AS INTEGER), 1) + 1 AS TEXT), is_public = 1, updated_at = excluded.updated_at " +
        "RETURNING value_json",
    )
    .bind(SETTING_KEYS.CACHE_EPOCH, new Date().toISOString())
    .first<{ value_json?: string }>();
  const parsed = result?.value_json ? Number.parseInt(result.value_json, 10) : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 2;
}

export interface SiteSettingBatchEntry {
  key: string;
  value: unknown;
  isPublic: boolean;
}

export function prepareCacheEpochBumpStatement(
  d1: D1Database,
  nowIso = new Date().toISOString(),
): D1PreparedStatement {
  const epochSql =
    "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, '2', 1, ?) " +
    "ON CONFLICT(key) DO UPDATE SET value_json = CAST(COALESCE(CAST(site_settings.value_json AS INTEGER), 1) + 1 AS TEXT), is_public = 1, updated_at = excluded.updated_at " +
    "RETURNING value_json";
  return d1.prepare(epochSql).bind(SETTING_KEYS.CACHE_EPOCH, nowIso);
}

export function parseCacheEpochFromBatchResult(
  result: { results?: unknown[] } | undefined,
): number {
  const firstRow = result?.results?.[0] as { value_json?: string } | undefined;
  const parsed = firstRow?.value_json ? Number.parseInt(firstRow.value_json, 10) : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 2;
}

export async function upsertSiteSettingsWithEpochBump(
  d1: D1Database,
  entries: ReadonlyArray<SiteSettingBatchEntry>,
): Promise<number> {
  const nowIso = new Date().toISOString();
  const upsertSql =
    "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, ?, ?) " +
    "ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, is_public = excluded.is_public, updated_at = excluded.updated_at";

  const stmts: D1PreparedStatement[] = entries.map((entry) =>
    d1
      .prepare(upsertSql)
      .bind(entry.key, JSON.stringify(entry.value), entry.isPublic ? 1 : 0, nowIso),
  );

  stmts.push(prepareCacheEpochBumpStatement(d1, nowIso));

  const results = await d1.batch<{ value_json?: string }>(stmts);
  return parseCacheEpochFromBatchResult(results[results.length - 1]);
}
