import type {
  LocalizeFriendAvatarItemResult,
  LocalizeFriendAvatarsResponse,
} from "@openrin/contracts";
import {
  parseCacheEpochFromBatchResult,
  prepareCacheEpochBumpStatement,
  readSetting,
  SETTING_KEYS,
} from "@openrin/core";
import { batchStatements } from "@openrin/db";
import {
  AppError,
  DEFAULT_STORAGE_S3,
  MAX_PUBLIC_AVATAR_BYTES,
  normalizeHttpUrl,
  type RouterContext,
  readResponseBytesLimited,
  type ServerEnv,
  type StoredStorageConfig,
  sniffImageMimeFromBytes,
  storeUploadedImage,
} from "@openrin/server/plugin-helpers";

const LOCALIZE_CONCURRENCY = 4;
const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 8000;
const AVATAR_USER_AGENT = "Rin-FriendAvatarSync/1.0 (+https://github.com/openrin/rin)";

const SUPPORTED_SNIFFED_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
  "image/x-icon",
]);

function isPrivateOrReservedIpv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p))) {
    return false;
  }
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => n < 0 || n > 255)) return false;
  const [a, b] = nums as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isPrivateOrReservedHost(hostname: string): boolean {
  const clean = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (!clean) return true;
  if (
    clean === "localhost" ||
    clean.endsWith(".localhost") ||
    clean.endsWith(".local") ||
    clean.endsWith(".internal")
  ) {
    return true;
  }
  if (isPrivateOrReservedIpv4(clean)) return true;
  if (
    clean === "::1" ||
    clean === "::" ||
    clean.startsWith("fc") ||
    clean.startsWith("fd") ||
    clean.startsWith("fe80:") ||
    clean.startsWith("::ffff:")
  ) {
    return true;
  }
  return false;
}

export function isSafeExternalAvatarUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    if (isPrivateOrReservedHost(parsed.hostname)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function isAlreadyLocalAvatarUrl(
  avatarUrl: string,
  selfOrigin: string,
  s3AccessHost: string,
): boolean {
  const trimmed = avatarUrl.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith("/blob/")) return true;
  if (selfOrigin && trimmed.startsWith(`${selfOrigin}/blob/`)) return true;
  const normalizedHost = normalizeHttpUrl(s3AccessHost);
  if (normalizedHost && trimmed.startsWith(`${normalizedHost}/`)) return true;
  return false;
}

async function fetchExternalAvatarBytes(
  initialUrl: string,
  fetchImpl: typeof fetch,
): Promise<{ bytes: Uint8Array; declaredMime: string }> {
  let currentUrl = initialUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (!isSafeExternalAvatarUrl(currentUrl)) {
      throw new Error("Blocked unsafe avatar URL");
    }
    const res = await fetchImpl(currentUrl, {
      method: "GET",
      headers: {
        "User-Agent": AVATAR_USER_AGENT,
        Accept: "image/avif,image/webp,image/png,image/jpeg,image/gif,image/svg+xml,image/*;q=0.8",
      },
      redirect: "manual",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => {});
      const location = res.headers.get("location");
      if (!location || hop === MAX_REDIRECTS) {
        throw new Error(`Redirect failed (${res.status})`);
      }
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }

    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`HTTP ${res.status}`);
    }

    const bytes = await readResponseBytesLimited(res, MAX_PUBLIC_AVATAR_BYTES);
    if (!bytes || bytes.byteLength === 0) {
      throw new Error("Empty or oversized image");
    }
    const declaredMime = res.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
    return { bytes, declaredMime };
  }

  throw new Error("Too many redirects");
}

function detectDownloadedAvatarFormat(
  bytes: Uint8Array,
  declaredMime: string,
): { mimeType: string; ext: string } | null {
  const sniffed = sniffImageMimeFromBytes(bytes);
  if (sniffed && SUPPORTED_SNIFFED_MIMES.has(sniffed.mimeType)) {
    return sniffed;
  }

  const headText = new TextDecoder().decode(bytes.subarray(0, 512)).trimStart();
  if (declaredMime === "image/svg+xml" || /^<(?:svg|\?xml\b)/i.test(headText)) {
    if (/<svg\b/i.test(headText)) {
      return { mimeType: "image/svg+xml", ext: "svg" };
    }
  }

  return null;
}

export async function localizeFriendAvatars(
  c: RouterContext<ServerEnv>,
  ids: readonly number[],
  options?: { fetchImpl?: typeof fetch },
): Promise<LocalizeFriendAvatarsResponse> {
  const db = c.get("db");
  const rawDb = c.get("rawDb");
  const user = c.get("user");
  const uniqueIds = [...new Set(ids)];
  const fetchImpl = options?.fetchImpl ?? fetch;
  const selfOrigin = new URL(c.req.url).origin;

  const placeholders = uniqueIds.map(() => "?").join(", ");
  const [rowsRes, s3Cfg] = await Promise.all([
    rawDb
      .prepare(`SELECT id, avatar_url FROM friends WHERE id IN (${placeholders})`)
      .bind(...uniqueIds)
      .all<{ id: number; avatar_url: string }>(),
    readSetting<StoredStorageConfig>(db, SETTING_KEYS.STORAGE_S3, DEFAULT_STORAGE_S3),
  ]);

  const rowMap = new Map((rowsRes.results ?? []).map((r) => [r.id, r.avatar_url]));
  const orderedResults: Array<{
    id: number;
    result: LocalizeFriendAvatarItemResult;
    newAvatarUrl?: string;
  }> = new Array(uniqueIds.length);

  let cursor = 0;
  let storageError: AppError | null = null;
  const workerCount = Math.min(LOCALIZE_CONCURRENCY, uniqueIds.length);

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < uniqueIds.length && !storageError) {
        const idx = cursor;
        cursor += 1;
        const id = uniqueIds[idx]!;
        const currentUrl = rowMap.get(id);

        if (currentUrl === undefined) {
          orderedResults[idx] = {
            id,
            result: { id, status: "failed", reason: "Friend not found" },
          };
          continue;
        }

        if (isAlreadyLocalAvatarUrl(currentUrl, selfOrigin, s3Cfg.s3AccessHost ?? "")) {
          orderedResults[idx] = {
            id,
            result: { id, status: "skipped", avatarUrl: currentUrl },
          };
          continue;
        }

        if (!isSafeExternalAvatarUrl(currentUrl)) {
          orderedResults[idx] = {
            id,
            result: { id, status: "failed", reason: "Invalid or unsafe avatar URL" },
          };
          continue;
        }

        try {
          const { bytes, declaredMime } = await fetchExternalAvatarBytes(currentUrl, fetchImpl);
          const format = detectDownloadedAvatarFormat(bytes, declaredMime);
          if (!format) {
            orderedResults[idx] = {
              id,
              result: { id, status: "failed", reason: "Unsupported image format" },
            };
            continue;
          }

          const file = new File([bytes.slice()], `friend-${id}.${format.ext}`, {
            type: format.mimeType,
          });
          const asset = await storeUploadedImage(c, file, user?.id ?? null, {
            preloadedS3Cfg: s3Cfg,
            maxBytes: MAX_PUBLIC_AVATAR_BYTES,
            verifyMagicBytes: format.mimeType !== "image/svg+xml",
          });

          orderedResults[idx] = {
            id,
            result: { id, status: "localized", avatarUrl: asset.url },
            newAvatarUrl: asset.url,
          };
        } catch (err) {
          if (err instanceof AppError && err.message === "media.storageNotConfigured") {
            storageError = err;
            return;
          }
          const reason = err instanceof Error ? err.message : String(err);
          orderedResults[idx] = {
            id,
            result: { id, status: "failed", reason: reason.slice(0, 120) },
          };
        }
      }
    }),
  );

  if (storageError) {
    throw storageError;
  }

  const nowIso = new Date().toISOString();
  const updates = orderedResults.filter((item) => Boolean(item.newAvatarUrl));
  let cacheEpoch = 0;

  if (updates.length > 0) {
    const stmts = updates.map((item) =>
      rawDb
        .prepare("UPDATE friends SET avatar_url = ?, updated_at = ? WHERE id = ?")
        .bind(item.newAvatarUrl, nowIso, item.id),
    );
    const epochStmt = prepareCacheEpochBumpStatement(rawDb, nowIso);
    const batchRes = await batchStatements(rawDb, [...stmts, epochStmt]);
    cacheEpoch = parseCacheEpochFromBatchResult(
      batchRes[batchRes.length - 1] as D1Result<{ value_json?: string }> | undefined,
    );
  }

  let localizedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  const results = orderedResults.map((item) => {
    if (item.result.status === "localized") localizedCount += 1;
    else if (item.result.status === "skipped") skippedCount += 1;
    else failedCount += 1;
    return item.result;
  });

  return {
    ok: true,
    localizedCount,
    skippedCount,
    failedCount,
    results,
    cacheEpoch,
  };
}
