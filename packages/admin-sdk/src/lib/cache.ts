export interface CacheEntry<T> {
  data: T;
  etag: string | null;
  fetchedAt: number;
}

export interface CacheFetchResult<T> {
  data?: T;
  etag: string | null;
  notModified?: boolean;
}

const store = new Map<string, CacheEntry<unknown>>();
const inFlight = new Map<string, Promise<unknown>>();
const keyEpochs = new Map<string, number>();
let clearEpoch = 0;

function getKeyEpoch(key: string): number {
  return keyEpochs.get(key) ?? 0;
}

function bumpKeyEpoch(key: string): void {
  keyEpochs.set(key, getKeyEpoch(key) + 1);
}

export function peekCache<T>(key: string): T | undefined {
  return store.get(key)?.data as T | undefined;
}

export function getCacheEntry<T>(key: string): CacheEntry<T> | undefined {
  return store.get(key) as CacheEntry<T> | undefined;
}

export function setCache<T>(key: string, data: T, etag: string | null = null): void {
  store.set(key, { data, etag, fetchedAt: Date.now() });
}

export function patchCache<T>(key: string, updater: (prev: T) => T): void {
  const existing = store.get(key) as CacheEntry<T> | undefined;
  if (!existing) return;
  store.set(key, {
    data: updater(existing.data),
    etag: null,
    fetchedAt: Date.now(),
  });
}

export function patchCacheByPrefix<T>(prefix: string, updater: (prev: T, key: string) => T): void {
  for (const [key, entry] of store.entries()) {
    if (key.startsWith(prefix)) {
      store.set(key, {
        data: updater(entry.data as T, key),
        etag: null,
        fetchedAt: Date.now(),
      });
    }
  }
}

export function invalidateCache(keyOrPrefix: string): void {
  for (const key of store.keys()) {
    if (key === keyOrPrefix || key.startsWith(keyOrPrefix)) {
      store.delete(key);
      bumpKeyEpoch(key);
    }
  }
  for (const key of inFlight.keys()) {
    if (key === keyOrPrefix || key.startsWith(keyOrPrefix)) {
      inFlight.delete(key);
      bumpKeyEpoch(key);
    }
  }
}

export function clearCache(): void {
  clearEpoch += 1;
  store.clear();
  inFlight.clear();
  keyEpochs.clear();
}

export async function cachedFetch<T>(
  key: string,
  fetcher: (etag: string | null) => Promise<CacheFetchResult<T>>,
  options?: { ttlMs?: number; force?: boolean },
): Promise<T> {
  const ttlMs = options?.ttlMs ?? 60_000;
  const force = options?.force ?? false;
  const existing = store.get(key) as CacheEntry<T> | undefined;

  if (!force && existing && Date.now() - existing.fetchedAt < ttlMs) {
    return existing.data;
  }

  if (!force) {
    const active = inFlight.get(key) as Promise<T> | undefined;
    if (active) {
      return active;
    }
  }

  const startClearEpoch = clearEpoch;
  const startKeyEpoch = getKeyEpoch(key);
  const promise = (async () => {
    const res = await fetcher(existing?.etag ?? null);
    if (clearEpoch !== startClearEpoch || getKeyEpoch(key) !== startKeyEpoch) {
      if (res.data !== undefined) return res.data;
      return cachedFetch(key, fetcher, { ...options, force: true });
    }
    if (res.notModified && existing) {
      const refreshed: CacheEntry<T> = {
        data: existing.data,
        etag: res.etag ?? existing.etag,
        fetchedAt: Date.now(),
      };
      store.set(key, refreshed);
      return existing.data;
    }
    if (res.data === undefined) {
      throw new Error(`Cache fetcher for "${key}" returned no data`);
    }
    setCache(key, res.data, res.etag);
    return res.data;
  })().finally(() => {
    if (inFlight.get(key) === promise) {
      inFlight.delete(key);
    }
  });

  inFlight.set(key, promise);
  return promise;
}
