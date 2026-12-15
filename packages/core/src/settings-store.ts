import { type RinDatabase, siteSettings } from "@rin/db";
import { eq } from "drizzle-orm";
import { SETTING_KEYS } from "./settings.ts";

export async function upsertSiteSetting(
  db: RinDatabase,
  key: string,
  value: unknown,
  isPublic: boolean,
): Promise<void> {
  const valueJson = JSON.stringify(value);
  const nowIso = new Date().toISOString();
  await db
    .insert(siteSettings)
    .values({
      key,
      valueJson,
      isPublic,
      updatedAt: nowIso,
    })
    .onConflictDoUpdate({
      target: siteSettings.key,
      set: {
        valueJson,
        isPublic,
        updatedAt: nowIso,
      },
    });
}

export async function readSetting<T>(db: RinDatabase, key: string, fallback: T): Promise<T> {
  try {
    const rows = await db
      .select({ valueJson: siteSettings.valueJson })
      .from(siteSettings)
      .where(eq(siteSettings.key, key))
      .limit(1);
    const raw = rows[0]?.valueJson;
    if (!raw) {
      return fallback;
    }
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function bumpCacheEpoch(db: RinDatabase): Promise<number> {
  const current = await readSetting<number>(db, SETTING_KEYS.CACHE_EPOCH, 1);
  const nextEpoch = Number.isFinite(current) && current >= 1 ? current + 1 : 2;
  await upsertSiteSetting(db, SETTING_KEYS.CACHE_EPOCH, nextEpoch, true);
  return nextEpoch;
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
  result: D1Result<{ value_json?: string }> | undefined,
): number {
  const firstRow = result?.results?.[0];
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
