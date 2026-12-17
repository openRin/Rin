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

function deleteInFlightByPrefix(prefix: string): void {
  for (const key of inFlight.keys()) {
    if (key.startsWith(prefix)) {
      inFlight.delete(key);
    }
  }
}

export function peekCache<T>(key: string): T | undefined {
  return store.get(key)?.data as T | undefined;
}

export function getCacheEntry<T>(key: string): CacheEntry<T> | undefined {
  return store.get(key) as CacheEntry<T> | undefined;
}

export function setCache<T>(key: string, data: T, etag: string | null = null): void {
  inFlight.delete(key);
  store.set(key, { data, etag, fetchedAt: Date.now() });
}

export function patchCache<T>(key: string, updater: (prev: T) => T): void {
  inFlight.delete(key);
  const existing = store.get(key) as CacheEntry<T> | undefined;
  if (!existing) return;
  store.set(key, {
    data: updater(existing.data),
    etag: null,
    fetchedAt: Date.now(),
  });
}

export function patchCacheByPrefix<T>(prefix: string, updater: (prev: T, key: string) => T): void {
  deleteInFlightByPrefix(prefix);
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
    if (key.startsWith(keyOrPrefix)) {
      store.delete(key);
    }
  }
  deleteInFlightByPrefix(keyOrPrefix);
}

export function clearCache(): void {
  store.clear();
  inFlight.clear();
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

  let promise!: Promise<T>;
  promise = (async () => {
    const res = await fetcher(existing?.etag ?? null);
    if (inFlight.get(key) !== promise) {
      if (res.data !== undefined) return res.data;
      if (res.notModified) {
        return cachedFetch(key, fetcher, { ...options, force: false });
      }
      throw new Error(`Cache fetcher for "${key}" returned no data`);
    }
    if (res.notModified && existing) {
      store.set(key, {
        data: existing.data,
        etag: res.etag ?? existing.etag,
        fetchedAt: Date.now(),
      });
      return existing.data;
    }
    if (res.data === undefined) {
      throw new Error(`Cache fetcher for "${key}" returned no data`);
    }
    store.set(key, { data: res.data, etag: res.etag, fetchedAt: Date.now() });
    return res.data;
  })().finally(() => {
    if (inFlight.get(key) === promise) {
      inFlight.delete(key);
    }
  });

  inFlight.set(key, promise);
  return promise;
}
