import type { MirrorSyncJobDTO } from "@openrin/blog-core/contracts";
import {
  DEFAULT_R2_CACHE_CONFIG,
  normalizeR2CacheConfig,
  type R2CacheConfig,
} from "@openrin/contracts";
import { readSetting, SETTING_KEYS } from "@openrin/core";
import type { RinEnv } from "@openrin/server";
import { isR2RateLimitError, putR2WithRetry } from "./r2-retry.ts";
import {
  invalidateMirrorStatusCache,
  readMirrorStatusSnapshot,
  writeMirrorSummary,
} from "./status-cache.ts";
import {
  MANIFEST_KEY,
  MIRROR_DIRTY_KEY,
  type MirrorDirtyMarker,
  type MirrorManifest,
  PROGRESS_KEY,
} from "./types.ts";

export { invalidateMirrorStatusCache, readMirrorStatusSnapshot, writeMirrorSummary };

export function resolveMirrorDb(db: D1Database, d1Bookmark?: string): D1Database {
  return d1Bookmark && typeof db.withSession === "function"
    ? (db.withSession(d1Bookmark) as unknown as D1Database)
    : db;
}

export async function markMirrorDirty(bucket: R2Bucket, reason?: string): Promise<void> {
  const payload: MirrorDirtyMarker = {
    dirty: true,
    updatedAt: new Date().toISOString(),
    ...(reason ? { reason } : {}),
  };
  await putR2WithRetry(bucket, MIRROR_DIRTY_KEY, JSON.stringify(payload), {
    httpMetadata: { contentType: "application/json", cacheControl: "no-store" },
  });
  invalidateMirrorStatusCache(bucket);
}

export async function clearMirrorDirty(bucket: R2Bucket, startedAt?: string): Promise<void> {
  try {
    if (startedAt) {
      const startedMs = Date.parse(startedAt);
      if (Number.isFinite(startedMs)) {
        const existing = await bucket.get(MIRROR_DIRTY_KEY).catch(() => null);
        if (existing) {
          try {
            const parsed = JSON.parse(await existing.text()) as { updatedAt?: unknown };
            const dirtyMs =
              typeof parsed.updatedAt === "string" ? Date.parse(parsed.updatedAt) : Number.NaN;
            if (Number.isFinite(dirtyMs) && dirtyMs > startedMs) {
              return;
            }
          } catch {
            // Malformed marker can be cleared safely
          }
        }
      }
    }
    await bucket.delete(MIRROR_DIRTY_KEY);
    invalidateMirrorStatusCache(bucket);
  } catch {
    // Ignore cleanup errors
  }
}

export async function readMirrorR2CacheConfig(db: D1Database): Promise<R2CacheConfig> {
  try {
    const raw = await readSetting<unknown>(db, SETTING_KEYS.R2_CACHE_CONFIG, null);
    return raw ? normalizeR2CacheConfig(raw) : DEFAULT_R2_CACHE_CONFIG;
  } catch {
    return DEFAULT_R2_CACHE_CONFIG;
  }
}

export async function purgeCloudflareZoneUrls(
  env: RinEnv,
  urls: readonly string[],
): Promise<number> {
  const zoneId = env.CF_ZONE_ID?.trim();
  const apiToken = env.CF_API_TOKEN?.trim();
  if (!zoneId || !apiToken || urls.length === 0) return 0;
  const encodedZoneId = encodeURIComponent(zoneId);
  let purged = 0;
  for (let i = 0; i < urls.length; i += 30) {
    const files = urls.slice(i, i + 30);
    try {
      const res = await fetch(
        `https://api.cloudflare.com/client/v4/zones/${encodedZoneId}/purge_cache`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({ files }),
          signal: AbortSignal.timeout(10_000),
        },
      );
      await res.body?.cancel().catch(() => {});
      if (res.ok) purged += files.length;
    } catch {
      // Best-effort edge purge
    }
  }
  return purged;
}

function parseStringArrayRecord(raw: unknown): Record<string, string[]> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (Array.isArray(v)) {
      out[k] = v.filter((item): item is string => typeof item === "string");
    }
  }
  return out;
}

export async function readMirrorManifest(bucket: R2Bucket): Promise<MirrorManifest | null> {
  try {
    const obj = await bucket.get(MANIFEST_KEY);
    if (!obj) return null;
    const parsed = JSON.parse(await obj.text()) as Partial<MirrorManifest>;
    if (!Array.isArray(parsed.keys) || typeof parsed.entryKeys !== "object" || !parsed.entryKeys) {
      return null;
    }
    const entryTags = parseStringArrayRecord(parsed.entryTags);
    const pluginKeys = parseStringArrayRecord(parsed.pluginKeys);
    let hashes: Record<string, string> | undefined;
    if (parsed.hashes && typeof parsed.hashes === "object" && !Array.isArray(parsed.hashes)) {
      hashes = {};
      for (const [k, v] of Object.entries(parsed.hashes)) {
        if (typeof v === "string") hashes[k] = v;
      }
    }
    return {
      epoch: typeof parsed.epoch === "number" ? parsed.epoch : 1,
      keys: parsed.keys.filter((k): k is string => typeof k === "string"),
      entryKeys: parsed.entryKeys as Record<string, string[]>,
      ...(entryTags ? { entryTags } : {}),
      ...(pluginKeys ? { pluginKeys } : {}),
      ...(hashes ? { hashes } : {}),
    };
  } catch {
    return null;
  }
}

export async function writeMirrorManifest(
  bucket: R2Bucket,
  manifest: MirrorManifest,
): Promise<void> {
  await Promise.all([
    putR2WithRetry(bucket, MANIFEST_KEY, JSON.stringify(manifest), {
      httpMetadata: { contentType: "application/json", cacheControl: "no-store" },
    }),
    writeMirrorSummary(bucket, {
      epoch: manifest.epoch,
      pageCount: manifest.keys.length,
      updatedAt: new Date().toISOString(),
    }),
  ]);
  invalidateMirrorStatusCache(bucket);
}

export function createInitialMirrorJob(): MirrorSyncJobDTO {
  const now = new Date().toISOString();
  return {
    status: "running",
    total: 0,
    completed: 0,
    written: 0,
    deleted: 0,
    purged: 0,
    startedAt: now,
    updatedAt: now,
    finishedAt: null,
    durationMs: null,
  };
}

export async function writeMirrorSyncProgress(
  bucket: R2Bucket,
  job: MirrorSyncJobDTO,
): Promise<void> {
  await putR2WithRetry(bucket, PROGRESS_KEY, JSON.stringify(job), {
    httpMetadata: { contentType: "application/json", cacheControl: "no-store" },
  });
  invalidateMirrorStatusCache(bucket);
}

const PROGRESS_THROTTLE_MS = 900;

export async function writeMirrorSyncProgressIfAdvancing(
  bucket: R2Bucket,
  next: MirrorSyncJobDTO,
): Promise<void> {
  const existingObj = await bucket.get(PROGRESS_KEY).catch(() => null);
  let etag: string | undefined;
  if (existingObj) {
    etag = typeof existingObj.etag === "string" && existingObj.etag ? existingObj.etag : undefined;
    try {
      const existing = JSON.parse(await existingObj.text()) as Partial<MirrorSyncJobDTO>;
      const existingStart =
        typeof existing.startedAt === "string" ? Date.parse(existing.startedAt) : Number.NaN;
      const nextStart = Date.parse(next.startedAt);
      if (
        Number.isFinite(existingStart) &&
        Number.isFinite(nextStart) &&
        existingStart > nextStart
      ) {
        return;
      }
      if (existing.startedAt === next.startedAt) {
        if (existing.status && existing.status !== "running") return;
        if (typeof existing.completed === "number" && existing.completed >= next.completed) return;
        if (
          existing.status === "running" &&
          next.status === "running" &&
          next.completed < next.total &&
          typeof existing.updatedAt === "string" &&
          Date.now() - Date.parse(existing.updatedAt) < PROGRESS_THROTTLE_MS
        ) {
          return;
        }
      }
    } catch {
      // Malformed progress payload can be overwritten safely
    }
  }
  try {
    await bucket.put(PROGRESS_KEY, JSON.stringify(next), {
      httpMetadata: { contentType: "application/json", cacheControl: "no-store" },
      ...(etag ? { onlyIf: { etagMatches: etag } } : {}),
    });
  } catch (err) {
    if (next.status === "running" && isR2RateLimitError(err)) {
      return;
    }
    throw err;
  }
  invalidateMirrorStatusCache(bucket);
}

const R2_BULK_DELETE_BATCH = 500;

export async function deleteR2KeysBulk(bucket: R2Bucket, keys: readonly string[]): Promise<void> {
  const unique = [...new Set(keys)].filter(Boolean);
  if (unique.length === 0) return;
  for (let i = 0; i < unique.length; i += R2_BULK_DELETE_BATCH) {
    const chunk = unique.slice(i, i + R2_BULK_DELETE_BATCH);
    try {
      if (chunk.length === 1) {
        await bucket.delete(chunk[0]!);
      } else {
        await bucket.delete(chunk);
      }
    } catch {
      for (let j = 0; j < chunk.length; j += 20) {
        await Promise.all(chunk.slice(j, j + 20).map((k) => bucket.delete(k).catch(() => {})));
      }
    }
  }
}

export async function listR2KeysByPrefix(bucket: R2Bucket, prefix: string): Promise<string[]> {
  const keys: string[] = [];
  let cursor: string | undefined;
  while (true) {
    const res = await bucket.list({ prefix, cursor });
    for (const obj of res.objects) {
      keys.push(obj.key);
    }
    if (!res.truncated || !res.cursor) break;
    cursor = res.cursor;
  }
  return keys;
}
