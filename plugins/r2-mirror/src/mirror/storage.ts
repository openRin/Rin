import type { MirrorSyncJobDTO } from "@openrin/blog-core/contracts";
import {
  DEFAULT_R2_CACHE_CONFIG,
  normalizeR2CacheConfig,
  type R2CacheConfig,
} from "@openrin/contracts";
import { readSetting, SETTING_KEYS } from "@openrin/core";
import type { RinEnv } from "@openrin/server";
import { injectFaviconIntoAdminHtml } from "@openrin/web-host/admin-html";
import {
  MANIFEST_KEY,
  MIRROR_DIRTY_KEY,
  type MirrorDirtyMarker,
  type MirrorManifest,
  PROGRESS_KEY,
} from "./types.ts";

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
  await bucket.put(MIRROR_DIRTY_KEY, JSON.stringify(payload), {
    httpMetadata: { contentType: "application/json", cacheControl: "no-store" },
  });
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

export async function syncMirrorAdminFavicon(
  bucket: R2Bucket,
  env: RinEnv,
  origin: string,
  siteFavicon: string,
): Promise<string[]> {
  if (!siteFavicon.trim()) return [];
  try {
    let rawHtml = "";
    if (env.ASSETS) {
      const assetRes = await env.ASSETS.fetch(
        new Request(`${origin.replace(/\/+$/, "")}/admin/index.html`, { method: "GET" }),
      );
      if (assetRes.ok) {
        rawHtml = await assetRes.text();
      }
    }
    if (!rawHtml) {
      const obj = await bucket.get("admin/index.html");
      if (obj) rawHtml = await obj.text();
    }
    if (!rawHtml) return [];
    const updatedHtml = injectFaviconIntoAdminHtml(rawHtml, siteFavicon);
    if (updatedHtml === rawHtml) return [];
    await bucket.put("admin/index.html", updatedHtml, {
      httpMetadata: {
        contentType: "text/html; charset=utf-8",
        cacheControl: "no-cache, must-revalidate",
      },
    });
    const base = origin.replace(/\/+$/, "");
    return [`${base}/admin/`, `${base}/admin/index.html`];
  } catch {
    return [];
  }
}

export async function purgeCloudflareZoneUrls(
  env: RinEnv,
  urls: readonly string[],
): Promise<number> {
  const zoneId = env.CF_ZONE_ID?.trim();
  const apiToken = env.CF_API_TOKEN?.trim();
  if (!zoneId || !apiToken || urls.length === 0) return 0;
  let purged = 0;
  for (let i = 0; i < urls.length; i += 30) {
    const files = urls.slice(i, i + 30);
    try {
      const res = await fetch(`https://api.cloudflare.com/client/v4/zones/${zoneId}/purge_cache`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ files }),
      });
      if (res.ok) purged += files.length;
    } catch {
      // Best-effort edge purge
    }
  }
  return purged;
}

export async function readMirrorManifest(bucket: R2Bucket): Promise<MirrorManifest | null> {
  try {
    const obj = await bucket.get(MANIFEST_KEY);
    if (!obj) return null;
    const parsed = JSON.parse(await obj.text()) as Partial<MirrorManifest>;
    if (!Array.isArray(parsed.keys) || typeof parsed.entryKeys !== "object" || !parsed.entryKeys) {
      return null;
    }
    return {
      epoch: typeof parsed.epoch === "number" ? parsed.epoch : 1,
      keys: parsed.keys.filter((k): k is string => typeof k === "string"),
      entryKeys: parsed.entryKeys as Record<string, string[]>,
    };
  } catch {
    return null;
  }
}

export async function writeMirrorManifest(
  bucket: R2Bucket,
  manifest: MirrorManifest,
): Promise<void> {
  await bucket.put(MANIFEST_KEY, JSON.stringify(manifest), {
    httpMetadata: { contentType: "application/json", cacheControl: "no-store" },
  });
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
  await bucket.put(PROGRESS_KEY, JSON.stringify(job), {
    httpMetadata: { contentType: "application/json", cacheControl: "no-store" },
  });
}
