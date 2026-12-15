import type { PublicSiteConfig } from "@openrin/contracts/lite";
import { fetchSiteContextFast, SETTING_KEYS } from "@openrin/core/fast-reader";

export interface CacheMetaSnapshot {
  initialized: boolean;
  cacheEpoch: number;
}

const FRESH_INITIALIZED_MS = 10_000;
const FRESH_UNINITIALIZED_MS = 2_000;
const STALE_TTL_MS = 60_000;

interface CacheSlot<T> {
  value: T;
  fetchedAt: number;
}

let invalidationVersion = 0;
let metaSlot: CacheSlot<CacheMetaSnapshot> | null = null;
let siteSlot: CacheSlot<PublicSiteConfig> | null = null;
let metaInFlight: Promise<CacheMetaSnapshot> | null = null;

export function captureCacheVersion(): number {
  return invalidationVersion;
}

export function invalidateIsolateCaches(): void {
  invalidationVersion += 1;
  metaSlot = null;
  siteSlot = null;
  metaInFlight = null;
}

export function getFreshWarmSite(): PublicSiteConfig | null {
  const slot = siteSlot;
  if (!slot) return null;
  const age = Date.now() - slot.fetchedAt;
  const freshLimit = slot.value.initialized ? FRESH_INITIALIZED_MS : FRESH_UNINITIALIZED_MS;
  return age < freshLimit ? slot.value : null;
}

export function setWarmSite(site: PublicSiteConfig, startVersion: number): void {
  if (startVersion !== invalidationVersion) return;
  const now = Date.now();
  siteSlot = { value: site, fetchedAt: now };
  metaSlot = {
    value: { initialized: site.initialized, cacheEpoch: site.cacheEpoch },
    fetchedAt: now,
  };
}

async function queryCacheMeta(db: D1Database): Promise<CacheMetaSnapshot> {
  try {
    const res = await db
      .prepare("SELECT key, value_json FROM site_settings WHERE key IN (?, ?)")
      .bind(SETTING_KEYS.SITE_INITIALIZED, SETTING_KEYS.CACHE_EPOCH)
      .all<{ key: string; value_json: string }>();

    let initialized = false;
    let cacheEpoch = 1;
    for (const row of res.results ?? []) {
      if (row.key === SETTING_KEYS.SITE_INITIALIZED) {
        initialized = JSON.parse(row.value_json) === true;
      } else if (row.key === SETTING_KEYS.CACHE_EPOCH) {
        const parsed = Number(JSON.parse(row.value_json));
        if (Number.isFinite(parsed) && parsed > 0) {
          cacheEpoch = parsed;
        }
      }
    }
    return { initialized, cacheEpoch };
  } catch {
    return { initialized: false, cacheEpoch: 1 };
  }
}

function refreshMeta(db: D1Database): Promise<CacheMetaSnapshot> {
  if (metaInFlight) return metaInFlight;
  const startVersion = invalidationVersion;
  const promise = queryCacheMeta(db)
    .then((value) => {
      if (startVersion === invalidationVersion) {
        metaSlot = { value, fetchedAt: Date.now() };
      }
      return value;
    })
    .finally(() => {
      if (metaInFlight === promise) metaInFlight = null;
    });
  metaInFlight = promise;
  return promise;
}

export async function getCachedMeta(
  db: D1Database,
  waitUntil?: (promise: Promise<unknown>) => void,
): Promise<CacheMetaSnapshot> {
  const slot = metaSlot;
  if (slot) {
    const age = Date.now() - slot.fetchedAt;
    const freshLimit = slot.value.initialized ? FRESH_INITIALIZED_MS : FRESH_UNINITIALIZED_MS;
    if (age < freshLimit) return slot.value;
    if (slot.value.initialized && age < STALE_TTL_MS && waitUntil) {
      waitUntil(refreshMeta(db));
      return slot.value;
    }
  }
  return refreshMeta(db);
}

export async function getCachedSiteContextFast(db: D1Database): Promise<PublicSiteConfig> {
  const warm = getFreshWarmSite();
  if (warm) return warm;
  const version = captureCacheVersion();
  const site = await fetchSiteContextFast(db);
  setWarmSite(site, version);
  return site;
}
