import type { MirrorSyncJobDTO } from "@openrin/blog-core/contracts";
import {
  DEFAULT_R2_CACHE_CONFIG,
  normalizeR2CacheConfig,
  type R2CacheConfig,
} from "@openrin/contracts";
import { isMissingTableError, readSetting, SETTING_KEYS } from "@openrin/core";
import type { RinEnv } from "@openrin/server";
import { putR2WithRetry } from "./r2-retry.ts";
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

export async function readLatestMirrorJob(
  db: D1Database | undefined,
): Promise<MirrorSyncJobDTO | null> {
  if (!db) return null;
  try {
    const row = await db
      .prepare(
        "SELECT status, total, completed, meta_json, last_error, started_at, finished_at, created_at, updated_at FROM background_jobs WHERE type = 'mirror:sync' ORDER BY updated_at DESC LIMIT 1",
      )
      .first<{
        status: string;
        total: number;
        completed: number;
        meta_json: string;
        last_error: string | null;
        started_at: string | null;
        finished_at: string | null;
        created_at: string;
        updated_at: string;
      }>();
    if (!row) return null;
    let meta: Record<string, unknown> = {};
    try {
      meta = JSON.parse(row.meta_json || "{}") as Record<string, unknown>;
    } catch {
      meta = {};
    }
    const status: MirrorSyncJobDTO["status"] =
      row.status === "completed"
        ? "completed"
        : row.status === "failed" || row.status === "cancelled"
          ? "failed"
          : "running";
    const startedAt = row.started_at ?? row.created_at;
    return {
      status,
      total: Number(row.total ?? 0),
      completed: Number(row.completed ?? 0),
      written: typeof meta.written === "number" ? meta.written : Number(row.completed ?? 0),
      deleted: typeof meta.deleted === "number" ? meta.deleted : 0,
      purged: typeof meta.purged === "number" ? meta.purged : 0,
      startedAt,
      updatedAt: row.updated_at,
      finishedAt: row.finished_at,
      durationMs: typeof meta.durationMs === "number" ? meta.durationMs : null,
      ...(row.last_error ? { error: row.last_error } : {}),
    };
  } catch (err) {
    if (isMissingTableError(err)) return null;
    throw err;
  }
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
