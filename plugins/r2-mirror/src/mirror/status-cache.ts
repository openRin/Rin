import type { MirrorStatusDTO, MirrorSyncJobDTO } from "@openrin/blog-core/contracts";
import { putR2WithRetry } from "./r2-retry.ts";
import {
  MANIFEST_KEY,
  MIRROR_DIRTY_KEY,
  type MirrorSummary,
  PROGRESS_KEY,
  SUMMARY_KEY,
} from "./types.ts";

export const MIRROR_STATUS_CACHE_TTL_MS = 20_000;
export const MIRROR_STATUS_CACHE_MAX = 8;

const RUNNING_JOB_STALE_MS = 120_000;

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

function parseSummaryPayload(raw: string): { pageCount: number; epoch: number | null } | null {
  try {
    const parsed = JSON.parse(raw) as { epoch?: unknown; pageCount?: unknown };
    if (
      typeof parsed?.pageCount !== "number" ||
      !Number.isFinite(parsed.pageCount) ||
      parsed.pageCount < 0
    ) {
      return null;
    }
    const epoch =
      typeof parsed.epoch === "number" && Number.isFinite(parsed.epoch) ? parsed.epoch : null;
    return {
      pageCount: Math.floor(parsed.pageCount),
      epoch,
    };
  } catch {
    return null;
  }
}

function parseProgressPayload(raw: string, nowMs: number): MirrorSyncJobDTO | null {
  try {
    const parsedJob = JSON.parse(raw) as MirrorSyncJobDTO;
    if (!parsedJob || typeof parsedJob.status !== "string") return null;
    if (
      parsedJob.status === "running" &&
      nowMs - Date.parse(parsedJob.updatedAt) > RUNNING_JOB_STALE_MS
    ) {
      return {
        ...parsedJob,
        status: "failed",
        finishedAt: parsedJob.updatedAt,
        error: "Sync timed out or was interrupted",
      };
    }
    return parsedJob;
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
  const cacheKey = getBucketCacheKey(bucket, options?.prefix ?? "");
  if (!options?.bypassCache) {
    const cached = getCachedSnapshot(cacheKey, now);
    if (cached) return cached;
  }

  const [summaryObj, progressObj, dirtyObj] = await Promise.all([
    bucket.get(SUMMARY_KEY).catch(() => null),
    bucket.get(PROGRESS_KEY).catch(() => null),
    bucket.get(MIRROR_DIRTY_KEY).catch(() => null),
  ]);

  let pageCount = 0;
  let epoch: number | null = null;
  let initialized = false;
  let summaryValid = false;

  if (summaryObj) {
    const parsedSummary = parseSummaryPayload(await summaryObj.text().catch(() => ""));
    if (parsedSummary) {
      pageCount = parsedSummary.pageCount;
      initialized = pageCount > 0;
      epoch = parsedSummary.epoch;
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
        };
        if (Array.isArray(parsed.keys)) {
          pageCount = parsed.keys.length;
          initialized = pageCount > 0;
        }
        if (typeof parsed.epoch === "number" && Number.isFinite(parsed.epoch)) {
          epoch = parsed.epoch;
        }
        if (Array.isArray(parsed.keys) && epoch !== null) {
          await writeMirrorSummary(bucket, {
            epoch,
            pageCount,
            updatedAt: new Date(now).toISOString(),
          }).catch(() => {});
        }
      } catch {
        // Uninitialized or unreadable manifest treated as not yet synced
      }
    }
  }

  const job = progressObj
    ? parseProgressPayload(await progressObj.text().catch(() => ""), now)
    : null;
  const dirty = dirtyObj
    ? parseDirtyPayload(await dirtyObj.text().catch(() => ""))
    : { dirty: false, updatedAt: null };
  const needsRebuild = Boolean(initialized && dirty.dirty);

  const snapshot: MirrorStatusSnapshot = {
    initialized,
    pageCount,
    epoch,
    job,
    needsRebuild,
    dirtyUpdatedAt: needsRebuild ? dirty.updatedAt : null,
  };

  // Never cache an active running job or uninitialized state so isolates see live bootstrap completion
  if (initialized && job?.status !== "running") {
    setCachedSnapshot(cacheKey, snapshot, now);
  }

  return snapshot;
}
