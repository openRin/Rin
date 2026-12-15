import type { PublicSiteConfig } from "@rin/contracts";
import { type ContentDataProvider, SETTING_KEYS } from "@rin/core";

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
let siteInFlight: Promise<PublicSiteConfig> | null = null;

export function invalidateIsolateCaches(): void {
  invalidationVersion += 1;
  metaSlot = null;
  siteSlot = null;
  metaInFlight = null;
  siteInFlight = null;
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
  if (metaInFlight) {
    return metaInFlight;
  }
  const startVersion = invalidationVersion;
  const promise = queryCacheMeta(db)
    .then((value) => {
      if (startVersion === invalidationVersion) {
        metaSlot = { value, fetchedAt: Date.now() };
      }
      return value;
    })
    .finally(() => {
      if (metaInFlight === promise) {
        metaInFlight = null;
      }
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
    if (age < freshLimit) {
      return slot.value;
    }
    if (slot.value.initialized && age < STALE_TTL_MS && waitUntil) {
      waitUntil(refreshMeta(db));
      return slot.value;
    }
  }
  return refreshMeta(db);
}

function refreshSiteContext(provider: ContentDataProvider): Promise<PublicSiteConfig> {
  if (siteInFlight) {
    return siteInFlight;
  }
  const startVersion = invalidationVersion;
  const promise = provider
    .getSiteContext()
    .then((value) => {
      if (startVersion === invalidationVersion) {
        siteSlot = { value, fetchedAt: Date.now() };
      }
      return value;
    })
    .finally(() => {
      if (siteInFlight === promise) {
        siteInFlight = null;
      }
    });
  siteInFlight = promise;
  return promise;
}

export async function getCachedSiteContext(
  provider: ContentDataProvider,
  waitUntil?: (promise: Promise<unknown>) => void,
): Promise<PublicSiteConfig> {
  const slot = siteSlot;
  if (slot) {
    const age = Date.now() - slot.fetchedAt;
    const freshLimit = slot.value.initialized ? FRESH_INITIALIZED_MS : FRESH_UNINITIALIZED_MS;
    if (age < freshLimit) {
      return slot.value;
    }
    if (slot.value.initialized && age < STALE_TTL_MS && waitUntil) {
      waitUntil(refreshSiteContext(provider));
      return slot.value;
    }
  }
  return refreshSiteContext(provider);
}
