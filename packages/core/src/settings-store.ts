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
