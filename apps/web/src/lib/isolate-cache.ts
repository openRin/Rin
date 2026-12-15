import type { PublicSiteConfig } from "@openrin/contracts/lite";

const FRESH_INITIALIZED_MS = 10_000;
const FRESH_UNINITIALIZED_MS = 2_000;

interface CacheSlot<T> {
  value: T;
  fetchedAt: number;
}

let invalidationVersion = 0;
let siteSlot: CacheSlot<PublicSiteConfig> | null = null;

export function captureCacheVersion(): number {
  return invalidationVersion;
}

export function invalidateIsolateCaches(): void {
  invalidationVersion += 1;
  siteSlot = null;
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
  siteSlot = { value: site, fetchedAt: Date.now() };
}
