import type { UserDTO } from "@openrin/contracts";
import type { StoredStorageConfig } from "./settings-store.ts";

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

export interface PluginSnapshotSlot {
  readonly forcedEnv: string | undefined;
  value?: CachedReconcileSnapshot;
  pending?: Promise<CachedReconcileSnapshot>;
}

export interface IsolateCacheBucket {
  pluginSnapshot?: PluginSnapshotSlot;
  authHits: Map<string, CachedAuthHit>;
  patLastUsed: Map<number, number>;
  corsOrigins?: { origins: string[]; expiresAt: number };
  metaSettings?: {
    favicon?: { value: string; expiresAt: number };
    s3?: { value: StoredStorageConfig | null; expiresAt: number };
    mediaCacheControl?: { value: string; expiresAt: number };
  };
  signingSecret?: string;
  setupInitialized?: boolean;
}

let isolateBuckets = new WeakMap<D1Database, IsolateCacheBucket>();

function isWeakMapKey(value: unknown): value is D1Database {
  return Boolean(value) && (typeof value === "object" || typeof value === "function");
}

export function getIsolateCache(rawDb: D1Database | null | undefined): IsolateCacheBucket {
  if (!isWeakMapKey(rawDb)) {
    return {
      authHits: new Map(),
      patLastUsed: new Map(),
    };
  }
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

export function invalidateIsolateCache(rawDb?: D1Database | null): void {
  if (rawDb !== undefined) {
    if (isWeakMapKey(rawDb)) {
      isolateBuckets.delete(rawDb);
    }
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
