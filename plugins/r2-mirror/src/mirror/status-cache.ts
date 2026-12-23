import type { MirrorStatusDTO } from "@openrin/blog-core/contracts";
import { getWorkerAssetManifestHash } from "./asset-fingerprint.ts";
import { putR2WithRetry } from "./r2-retry.ts";
import { MANIFEST_KEY, MIRROR_DIRTY_KEY, type MirrorSummary, SUMMARY_KEY } from "./types.ts";

export const MIRROR_STATUS_CACHE_TTL_MS = 20_000;
export const MIRROR_STATUS_CACHE_MAX = 8;

export type MirrorStatusSnapshot = Omit<MirrorStatusDTO, "bound" | "bindingName" | "siteOrigin">;

interface CachedMirrorStatus {
  snapshot: MirrorStatusSnapshot;
  expiresAt: number;
}

const bucketIds = new WeakMap<R2Bucket, number>();
let nextBucketId = 1;
const statusCache = new Map<string, CachedMirrorStatus>();

function getBucketCacheKey(bucket: R2Bucket, prefix = ""): string {
  let id = bucketIds.get(bucket);
  if (id === undefined) {
    id = nextBucketId++;
    bucketIds.set(bucket, id);
  }
  return `${id}:${prefix}`;
}

function getCachedSnapshot(key: string, now: number): MirrorStatusSnapshot | null {
  const entry = statusCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= now) {
    statusCache.delete(key);
    return null;
  }
  // Refresh LRU recency
  statusCache.delete(key);
  statusCache.set(key, entry);
  return entry.snapshot;
}

function setCachedSnapshot(key: string, snapshot: MirrorStatusSnapshot, now: number): void {
  for (const [k, entry] of statusCache) {
    if (entry.expiresAt <= now) {
      statusCache.delete(k);
    }
  }
  statusCache.delete(key);
  while (statusCache.size >= MIRROR_STATUS_CACHE_MAX) {
    const oldestKey = statusCache.keys().next().value;
    if (oldestKey === undefined) break;
    statusCache.delete(oldestKey);
  }
  statusCache.set(key, {
    snapshot,
    expiresAt: now + MIRROR_STATUS_CACHE_TTL_MS,
  });
}

export function invalidateMirrorStatusCache(bucket?: R2Bucket, prefix?: string): void {
  if (!bucket) {
    statusCache.clear();
    return;
  }
  const id = bucketIds.get(bucket);
  if (id === undefined) return;
  if (prefix !== undefined) {
    statusCache.delete(`${id}:${prefix}`);
    return;
  }
  const keyPrefix = `${id}:`;
  for (const key of statusCache.keys()) {
    if (key.startsWith(keyPrefix)) {
      statusCache.delete(key);
    }
  }
}

export function getMirrorStatusCacheSizeForTest(): number {
  return statusCache.size;
}

export async function writeMirrorSummary(bucket: R2Bucket, summary: MirrorSummary): Promise<void> {
  await putR2WithRetry(bucket, SUMMARY_KEY, JSON.stringify(summary), {
    httpMetadata: { contentType: "application/json", cacheControl: "no-store" },
  });
  invalidateMirrorStatusCache(bucket);
}

function parseSummaryPayload(
  raw: string,
): { pageCount: number; epoch: number | null; assetsHash: string | null } | null {
  try {
    const parsed = JSON.parse(raw) as {
      epoch?: unknown;
      pageCount?: unknown;
      assetsHash?: unknown;
    };
    if (
      typeof parsed?.pageCount !== "number" ||
      !Number.isFinite(parsed.pageCount) ||
      parsed.pageCount < 0
    ) {
      return null;
    }
    const epoch =
      typeof parsed.epoch === "number" && Number.isFinite(parsed.epoch) ? parsed.epoch : null;
    const assetsHash =
      typeof parsed.assetsHash === "string" && parsed.assetsHash ? parsed.assetsHash : null;
    return {
      pageCount: Math.floor(parsed.pageCount),
      epoch,
      assetsHash,
    };
  } catch {
    return null;
  }
}

function parseDirtyPayload(raw: string): { dirty: boolean; updatedAt: string | null } {
  try {
    const parsedDirty = JSON.parse(raw) as { dirty?: unknown; updatedAt?: unknown };
    if (parsedDirty?.dirty === true) {
      return {
        dirty: true,
        updatedAt: typeof parsedDirty.updatedAt === "string" ? parsedDirty.updatedAt : null,
      };
    }
    return { dirty: false, updatedAt: null };
  } catch {
    return { dirty: false, updatedAt: null };
  }
}

export async function readMirrorStatusSnapshot(
  bucket: R2Bucket,
  options?: { prefix?: string; now?: number; bypassCache?: boolean },
): Promise<MirrorStatusSnapshot> {
  const now = options?.now ?? Date.now();
  const workerAssetsHash = await getWorkerAssetManifestHash();
  const cacheKey = `${getBucketCacheKey(bucket, options?.prefix ?? "")}:${workerAssetsHash ?? ""}`;
  if (!options?.bypassCache) {
    const cached = getCachedSnapshot(cacheKey, now);
    if (cached) return cached;
  }

  const [summaryObj, dirtyObj] = await Promise.all([
    bucket.get(SUMMARY_KEY).catch(() => null),
    bucket.get(MIRROR_DIRTY_KEY).catch(() => null),
  ]);

  let pageCount = 0;
  let epoch: number | null = null;
  let summaryAssetsHash: string | null = null;
  let initialized = false;
  let summaryValid = false;

  if (summaryObj) {
    const parsedSummary = parseSummaryPayload(await summaryObj.text().catch(() => ""));
    if (parsedSummary) {
      pageCount = parsedSummary.pageCount;
      initialized = pageCount > 0;
      epoch = parsedSummary.epoch;
      summaryAssetsHash = parsedSummary.assetsHash;
      summaryValid = true;
    }
  }

  if (!summaryValid) {
    const manifestObj = await bucket.get(MANIFEST_KEY).catch(() => null);
    if (manifestObj) {
      try {
        const parsed = JSON.parse(await manifestObj.text()) as {
          epoch?: unknown;
          keys?: unknown;
          assetsHash?: unknown;
        };
        if (Array.isArray(parsed.keys)) {
          pageCount = parsed.keys.length;
          initialized = pageCount > 0;
        }
        if (typeof parsed.epoch === "number" && Number.isFinite(parsed.epoch)) {
          epoch = parsed.epoch;
        }
        if (typeof parsed.assetsHash === "string" && parsed.assetsHash) {
          summaryAssetsHash = parsed.assetsHash;
        }
        if (Array.isArray(parsed.keys) && epoch !== null) {
          await writeMirrorSummary(bucket, {
            epoch,
            ...(summaryAssetsHash ? { assetsHash: summaryAssetsHash } : {}),
            pageCount,
            updatedAt: new Date(now).toISOString(),
          }).catch(() => {});
        }
      } catch {
        // Uninitialized or unreadable manifest treated as not yet synced
      }
    }
  }

  const dirty = dirtyObj
    ? parseDirtyPayload(await dirtyObj.text().catch(() => ""))
    : { dirty: false, updatedAt: null };
  const assetsStale = Boolean(
    initialized && workerAssetsHash && summaryAssetsHash && summaryAssetsHash !== workerAssetsHash,
  );
  const needsRebuild = Boolean(initialized && (dirty.dirty || assetsStale));

  const snapshot: MirrorStatusSnapshot = {
    initialized,
    pageCount,
    epoch,
    job: null,
    needsRebuild,
    dirtyUpdatedAt: needsRebuild ? dirty.updatedAt : null,
  };

  // Never cache uninitialized state so isolates see live bootstrap completion
  if (initialized) {
    setCachedSnapshot(cacheKey, snapshot, now);
  }

  return snapshot;
}
