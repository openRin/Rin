import type { UserDTO } from "@openrin/contracts";
import type { StoredGitHubOAuthConfig, StoredStorageConfig } from "./settings-store.ts";

export interface CachedReconcileSnapshot {
  states: Record<string, boolean>;
  configs: Record<string, Record<string, unknown>>;
  epoch: number;
  expiresAt: number;
}

export interface CachedAuthHit {
  user: UserDTO;
  sessionId: string | null;
  tokenId?: number;
  validUntilIso: string | null;
  expiresAt: number;
}

export interface IsolateCacheBucket {
  snapshot?: CachedReconcileSnapshot;
  snapshotInFlight?: Promise<CachedReconcileSnapshot>;
  snapshotGen?: number;
  featureStates?: { states: Record<string, boolean>; expiresAt: number };
  authHits: Map<string, CachedAuthHit>;
  patLastUsed: Map<number, number>;
  corsOrigins?: { origins: string[]; expiresAt: number };
  metaSettings?: {
    favicon?: { value: string; expiresAt: number };
    s3?: { value: StoredStorageConfig | null; expiresAt: number };
  };
  signingSecret?: string;
  oauthConfig?: { value: StoredGitHubOAuthConfig; expiresAt: number };
  setupInitialized?: boolean;
}

let isolateBuckets = new WeakMap<D1Database, IsolateCacheBucket>();

export function getIsolateCache(rawDb: D1Database): IsolateCacheBucket {
  let bucket = isolateBuckets.get(rawDb);
  if (!bucket) {
    bucket = {
      authHits: new Map(),
      patLastUsed: new Map(),
    };
    isolateBuckets.set(rawDb, bucket);
  }
  return bucket;
}

export function invalidateIsolateCache(rawDb?: D1Database): void {
  if (rawDb) {
    isolateBuckets.delete(rawDb);
    return;
  }
  isolateBuckets = new WeakMap();
}

export function setBoundedMapEntry<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= maxSize) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) {
      map.delete(oldestKey);
    }
  }
  map.set(key, value);
}
