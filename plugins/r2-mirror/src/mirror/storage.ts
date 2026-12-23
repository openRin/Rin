import type { MirrorStatusDTO } from "@openrin/blog-core/contracts";
import { DEFAULT_R2_CACHE_CONFIG, normalizeR2CacheConfig } from "@openrin/contracts";
import { isMissingTableError, SETTING_KEYS } from "@openrin/core";
import type { RinEnv } from "@openrin/server";
import { PAGE_INPUT_DEPS_R2_KEY } from "@openrin/server/input-provenance";
import { putR2WithRetry } from "./r2-retry.ts";
import { invalidateMirrorStatusCache, writeMirrorSummary } from "./status-cache.ts";
import {
  MANIFEST_KEY,
  MIRROR_DIRTY_KEY,
  type MirrorDirtyMarker,
  type MirrorManifest,
} from "./types.ts";

export { invalidateMirrorStatusCache, readMirrorStatusSnapshot } from "./status-cache.ts";

export function resolveMirrorDb({ DB: db }: RinEnv, bookmark?: string): D1Database {
  if (!bookmark || !db.withSession) return db;
  const session = db.withSession(bookmark);
  return {
    prepare: session.prepare.bind(session),
    batch: session.batch.bind(session),
    withSession: (constraint) =>
      !constraint || constraint === "first-unconstrained" ? session : db.withSession(constraint),
    exec: (query) => db.exec(query),
    dump: () => db.dump(),
  };
}

export async function writeMirrorJson(bucket: R2Bucket, key: string, value: unknown) {
  await putR2WithRetry(bucket, key, JSON.stringify(value), {
    httpMetadata: { contentType: "application/json", cacheControl: "no-store" },
  });
}

export async function readMirrorJson<T>(bucket: R2Bucket, key: string): Promise<T | null> {
  const obj = await bucket.get(key);
  if (!obj) return null;
  return JSON.parse(await obj.text()) as T;
}

export async function markMirrorDirty(bucket: R2Bucket, reason?: string) {
  await writeMirrorJson(bucket, MIRROR_DIRTY_KEY, {
    dirty: true,
    updatedAt: new Date().toISOString(),
    reason,
  } satisfies MirrorDirtyMarker);
  invalidateMirrorStatusCache(bucket);
}

export async function clearMirrorDirty(bucket: R2Bucket, startedAt?: string) {
  try {
    if (startedAt) {
      const startedMs = Date.parse(startedAt);
      if (Number.isFinite(startedMs)) {
        let obj: R2ObjectBody | null;
        try {
          obj = await bucket.get(MIRROR_DIRTY_KEY);
        } catch (err) {
          // Do not delete when the marker cannot be read because it may be newer.
          console.warn("[mirror] Could not read dirty marker before clear", err);
          return;
        }
        if (obj) {
          try {
            const parsed = JSON.parse(await obj.text()) as { updatedAt?: unknown };
            const dirtyMs =
              typeof parsed.updatedAt === "string" ? Date.parse(parsed.updatedAt) : Number.NaN;
            if (Number.isFinite(dirtyMs) && dirtyMs > startedMs) return;
          } catch {
            // Malformed marker JSON can be cleared safely.
          }
        }
      }
    }
    await bucket.delete(MIRROR_DIRTY_KEY);
    invalidateMirrorStatusCache(bucket);
  } catch (err) {
    console.warn("[mirror] Failed to clear dirty marker", err);
  }
}

export function cacheConfigQuery(db: D1Database) {
  return db
    .prepare("SELECT value_json FROM site_settings WHERE key = ?")
    .bind(SETTING_KEYS.R2_CACHE_CONFIG);
}

export function parseCacheConfig(raw?: string) {
  if (!raw) return DEFAULT_R2_CACHE_CONFIG;
  try {
    return normalizeR2CacheConfig(JSON.parse(raw));
  } catch {
    return DEFAULT_R2_CACHE_CONFIG;
  }
}

export async function readMirrorR2CacheConfig(db: D1Database) {
  const { results } = await cacheConfigQuery(db).all<{ value_json: string }>();
  return parseCacheConfig(results[0]?.value_json);
}

export async function purgeCloudflareZoneUrls(env: RinEnv, urls: readonly string[]) {
  const zoneId = env.CF_ZONE_ID?.trim();
  const token = env.CF_API_TOKEN?.trim();
  if (!zoneId || !token) return 0;
  const endpoint = `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(zoneId)}/purge_cache`;
  let purged = 0;
  for (let i = 0; i < urls.length; i += 30) {
    const files = urls.slice(i, i + 30);
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ files }),
        signal: AbortSignal.timeout(10_000),
      });
      await res.body?.cancel();
      if (res.ok) purged += files.length;
      else console.warn("[mirror] Zone purge failed", res.status);
    } catch (err) {
      console.warn("[mirror] Zone purge failed", err);
    }
  }
  return purged;
}

function stringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((s) => typeof s === "string" && s.trim());
}

export type MirrorDepsSnapshot =
  { state: "valid"; byPath: Record<string, string[]> } | { state: "empty" | "malformed" };

export async function readDepsSnapshot(bucket: R2Bucket): Promise<MirrorDepsSnapshot> {
  try {
    const index = await readMirrorJson<{ version?: number; byPath?: Record<string, unknown> }>(
      bucket,
      PAGE_INPUT_DEPS_R2_KEY,
    );
    const paths = index?.byPath;
    // The SDK already routes missing/empty indexes to the public fallback.
    // A malformed but nonempty map can instead look like a healthy miss.
    if (!paths || typeof paths !== "object") return { state: "empty" };
    const entries = Object.entries(paths);
    if (!entries.length) return { state: "empty" };
    if (
      Array.isArray(paths) ||
      (index?.version !== undefined && index.version !== 1) ||
      !entries.every(([path, tags]) => path.startsWith("/") && stringList(tags) && tags.length > 0)
    )
      return { state: "malformed" };
    return { state: "valid", byPath: paths as Record<string, string[]> };
  } catch (err) {
    if (err instanceof SyntaxError) return { state: "empty" };
    throw err;
  }
}

export async function readDepsState(bucket: R2Bucket) {
  return (await readDepsSnapshot(bucket)).state;
}

export async function readMirrorManifest(bucket: R2Bucket): Promise<MirrorManifest | null> {
  try {
    const manifest = await readMirrorJson<MirrorManifest>(bucket, MANIFEST_KEY);
    if (!manifest || !stringList(manifest.keys)) return null;
    for (const group of [manifest.entryKeys, manifest.pluginKeys]) {
      if (
        group !== undefined &&
        (!group ||
          typeof group !== "object" ||
          Array.isArray(group) ||
          !Object.values(group).every(stringList))
      )
        return null;
    }
    const { epoch, assetsHash, keys, entryKeys, pluginKeys, hashes } = manifest;
    return {
      epoch,
      ...(typeof assetsHash === "string" && assetsHash ? { assetsHash } : {}),
      keys,
      entryKeys,
      pluginKeys,
      hashes,
    };
  } catch (err) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
}

export async function writeMirrorManifest(
  bucket: R2Bucket,
  { epoch, assetsHash, keys, entryKeys, pluginKeys, hashes }: MirrorManifest,
) {
  await writeMirrorJson(bucket, MANIFEST_KEY, {
    epoch,
    ...(assetsHash ? { assetsHash } : {}),
    keys,
    entryKeys,
    pluginKeys,
    hashes,
  });
  await writeMirrorSummary(bucket, {
    epoch,
    ...(assetsHash ? { assetsHash } : {}),
    pageCount: keys.length,
    updatedAt: new Date().toISOString(),
  });
}

type MirrorJob = NonNullable<MirrorStatusDTO["job"]>;

export function createInitialMirrorJob(): MirrorJob {
  const startedAt = new Date().toISOString();
  return {
    status: "running",
    finishedAt: null,
    durationMs: 0,
    startedAt,
    updatedAt: startedAt,
    total: 0,
    completed: 0,
    written: 0,
    deleted: 0,
    purged: 0,
  };
}

export async function readLatestMirrorJob(db?: D1Database): Promise<MirrorJob | null> {
  if (!db) return null;
  try {
    const job = await db
      .prepare(
        `SELECT status, total, completed, COALESCE(started_at, created_at) AS startedAt,
        updated_at AS updatedAt, finished_at AS finishedAt, last_error AS error,
        CASE WHEN json_valid(meta_json) THEN meta_json END AS meta
       FROM background_jobs WHERE (dedupe_key = 'mirror:full' OR phase = 'mirror:failed-full'
        OR (type = 'mirror:sync' AND title = 'adminSettings.mirrorTaskFull')) AND status != 'cancelled'
       ORDER BY updated_at DESC LIMIT 1`,
      )
      .first<{
        status: string;
        total: number;
        completed: number;
        startedAt: string;
        updatedAt: string;
        finishedAt: string | null;
        meta: string | null;
        error: string | null;
      }>();
    if (!job) return null;
    const { status, meta, error, ...progress } = job;
    const stats = (meta && JSON.parse(meta)) as Partial<MirrorJob> | null;
    return {
      ...progress,
      status: status === "failed" ? "failed" : status === "completed" ? "completed" : "running",
      written: stats?.written ?? 0,
      deleted: stats?.deleted ?? 0,
      purged: stats?.purged ?? 0,
      durationMs: stats?.durationMs ?? 0,
      ...(error ? { error } : {}),
    };
  } catch (err) {
    if (isMissingTableError(err)) return null;
    throw err;
  }
}

export async function deleteR2KeysBulk(bucket: R2Bucket, keys: readonly string[]) {
  for (let i = 0; i < keys.length; i += 500) {
    const batch = keys.slice(i, i + 500);
    try {
      await bucket.delete(batch);
    } catch {
      // Some R2-compatible bindings only support single-object deletes.
      for (let j = 0; j < batch.length; j += 20) {
        await Promise.all(batch.slice(j, j + 20).map((key) => bucket.delete(key)));
      }
    }
  }
}

export async function listR2KeysByPrefix(bucket: R2Bucket, prefix: string) {
  const keys: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, cursor });
    for (const obj of page.objects) keys.push(obj.key);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return keys;
}
