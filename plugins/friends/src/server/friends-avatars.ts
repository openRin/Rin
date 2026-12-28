import type {
  LocalizeFriendAvatarItemResult,
  LocalizeFriendAvatarsResponse,
} from "@openrin/blog-core/contracts";
import type { RouterContext } from "@openrin/contracts/router";
import { SETTING_KEYS } from "@openrin/core";
import { batchStatements, chunkArray } from "@openrin/db";
import type { PluginRuntimeContext } from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "@openrin/server";
import { AppError } from "@openrin/server/errors";
import { sniffImageMimeFromBytes } from "@openrin/server/image-mime";
import { DEFAULT_STORAGE_S3, type StoredStorageConfig } from "@openrin/server/settings-store";
import { normalizeHttpUrl } from "@openrin/server/storage";
import { isBlockedRemoteHost, safeFetchRemoteBytes, safeJsonParse } from "@openrin/server/utils";
import { compressAvatarBytesWithImages } from "./avatar-compress.ts";
import {
  applyFriendAvatarUpdates,
  type FriendAvatarOpRuntime,
  MAX_FRIEND_AVATAR_BYTES,
  resolveStoreContext,
  runConcurrentPool,
  storeFriendAvatarImage,
} from "./friends-avatar-ops.ts";

const LOCALIZE_CONCURRENCY = 4;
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

function isSafeExternalAvatarUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return !isBlockedRemoteHost(parsed.hostname);
  } catch {
    return false;
  }
}

function parseHostedBase(raw: string): { origin: string; pathname: string } | null {
  const normalized = normalizeHttpUrl(raw);
  if (!normalized) return null;
  try {
    const parsed = new URL(normalized);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return {
      origin: parsed.origin.toLowerCase(),
      pathname: parsed.pathname.replace(/\/+$/, ""),
    };
  } catch {
    return null;
  }
}

export function isAlreadyLocalAvatarUrl(
  avatarUrl: string,
  selfOrigin: string,
  s3AccessHost: string,
): boolean {
  const trimmed = avatarUrl.trim();
  if (!trimmed || (trimmed.startsWith("/") && !trimmed.startsWith("//"))) return true;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  const originLower = parsed.origin.toLowerCase();

  const selfBase = parseHostedBase(selfOrigin);
  if (selfBase && originLower === selfBase.origin && parsed.pathname.startsWith("/blob/")) {
    return true;
  }

  const hostBase = parseHostedBase(s3AccessHost);
  if (hostBase && originLower === hostBase.origin) {
    if (!hostBase.pathname) return true;
    return (
      parsed.pathname === hostBase.pathname || parsed.pathname.startsWith(`${hostBase.pathname}/`)
    );
  }
  return false;
}

async function fetchExternalAvatarBytes(
  initialUrl: string,
  fetchImpl: typeof fetch,
): Promise<{ bytes: Uint8Array; declaredMime: string }> {
  const { bytes, contentType } = await safeFetchRemoteBytes(initialUrl, {
    maxBytes: MAX_FRIEND_AVATAR_BYTES,
    timeoutMs: FETCH_TIMEOUT_MS,
    accept: "image/avif,image/webp,image/png,image/jpeg,image/gif,image/svg+xml,image/*;q=0.8",
    headers: { "User-Agent": AVATAR_USER_AGENT },
    fetchImpl,
  });
  if (bytes.byteLength === 0) {
    throw new Error("Empty or oversized image");
  }
  return { bytes, declaredMime: contentType.split(";")[0]?.trim().toLowerCase() ?? "" };
}

function detectDownloadedAvatarFormat(
  bytes: Uint8Array,
  declaredMime: string,
): { mimeType: string; ext: string } | null {
  const sniffed = sniffImageMimeFromBytes(bytes);
  if (sniffed && SUPPORTED_SNIFFED_MIMES.has(sniffed.mimeType)) return sniffed;
  const headText = new TextDecoder().decode(bytes.subarray(0, 2048)).trimStart();
  if (
    (declaredMime === "image/svg+xml" || /^<(?:svg|\?xml\b)/i.test(headText)) &&
    /<svg\b/i.test(headText)
  ) {
    return { mimeType: "image/svg+xml", ext: "svg" };
  }
  return null;
}

export const LOCALIZE_AVATARS_QUEUE_TASK = "friends:localize-avatars";
export const LOCALIZE_AVATARS_QUEUE_THRESHOLD = 15;
export const LOCALIZE_AVATARS_QUEUE_CHUNK = 10;

export type LocalizeFriendAvatarsRuntime = FriendAvatarOpRuntime;

export async function localizeFriendAvatarsByIds(
  runtime: LocalizeFriendAvatarsRuntime,
  ids: readonly number[],
  options?: { fetchImpl?: typeof fetch; emit?: PluginRuntimeContext["emit"] },
): Promise<LocalizeFriendAvatarsResponse> {
  const db = runtime.db;
  const rawDb = runtime.rawDb ?? db;
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length === 0) {
    return {
      ok: true,
      localizedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      results: [],
      cacheEpoch: 0,
    };
  }
  const fetchImpl = options?.fetchImpl ?? fetch;
  const selfOrigin = runtime.selfOrigin ?? "";
  const storeContext = resolveStoreContext(runtime);

  const settingStmt = db
    .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
    .bind(SETTING_KEYS.STORAGE_S3);
  const friendStmts = chunkArray(uniqueIds, 80).map((chunk) =>
    rawDb
      .prepare(
        `SELECT id, name, avatar_url FROM friends WHERE id IN (${chunk.map(() => "?").join(", ")})`,
      )
      .bind(...chunk),
  );
  const batchRes = await batchStatements(rawDb, [settingStmt, ...friendStmts], 50);
  const rawS3 = (batchRes[0]?.results?.[0] as { value_json?: string } | undefined)?.value_json;
  const s3Cfg = safeJsonParse<StoredStorageConfig>(rawS3, DEFAULT_STORAGE_S3);
  const friendRows = batchRes
    .slice(1)
    .flatMap(
      (res) => (res?.results ?? []) as Array<{ id: number; name: string; avatar_url: string }>,
    );
  const rowMap = new Map(friendRows.map((r) => [r.id, { name: r.name, avatarUrl: r.avatar_url }]));

  const orderedResults: Array<{
    id: number;
    name: string;
    result: LocalizeFriendAvatarItemResult;
    newAvatarUrl?: string;
  }> = new Array(uniqueIds.length);
  let storageError: AppError | null = null;
  const fail = (id: number, reason: string) => ({
    id,
    name: "",
    result: { id, status: "failed" as const, reason },
  });

  await runConcurrentPool(
    uniqueIds.length,
    LOCALIZE_CONCURRENCY,
    async (idx) => {
      const id = uniqueIds[idx]!;
      const row = rowMap.get(id);
      if (row === undefined) {
        orderedResults[idx] = fail(id, "Friend not found");
        return;
      }
      if (isAlreadyLocalAvatarUrl(row.avatarUrl, selfOrigin, s3Cfg.s3AccessHost ?? "")) {
        orderedResults[idx] = {
          id,
          name: row.name,
          result: { id, status: "skipped", avatarUrl: row.avatarUrl },
        };
        return;
      }
      if (!isSafeExternalAvatarUrl(row.avatarUrl)) {
        orderedResults[idx] = fail(id, "Invalid or unsafe avatar URL");
        return;
      }

      try {
        const { bytes, declaredMime } = await fetchExternalAvatarBytes(row.avatarUrl, fetchImpl);
        const format = detectDownloadedAvatarFormat(bytes, declaredMime);
        if (!format) {
          orderedResults[idx] = fail(id, "Unsupported image format");
          return;
        }
        const processed = await compressAvatarBytesWithImages(runtime.env, bytes, format.mimeType);
        const file = new File([processed.bytes.slice()], `friend-${id}.${processed.ext}`, {
          type: processed.mimeType,
        });
        const asset = await storeFriendAvatarImage(
          options?.emit,
          storeContext,
          file,
          runtime.uploaderId,
          s3Cfg,
          {
            verifyMagicBytes: processed.mimeType !== "image/svg+xml",
            ...(processed.compressed
              ? { width: processed.width, height: processed.height, skipAutoCompress: true }
              : {}),
          },
        );
        orderedResults[idx] = {
          id,
          name: row.name,
          result: { id, status: "localized", avatarUrl: asset.url },
          newAvatarUrl: asset.url,
        };
      } catch (err) {
        if (err instanceof AppError && err.message === "media.storageNotConfigured") {
          storageError = err;
          return;
        }
        const reason = err instanceof Error ? err.message : String(err);
        orderedResults[idx] = fail(id, reason.slice(0, 120));
      }
    },
    () => storageError !== null,
  );

  if (storageError) throw storageError;

  const updates = orderedResults
    .filter((item): item is typeof item & { newAvatarUrl: string } => Boolean(item.newAvatarUrl))
    .map((item) => ({ id: item.id, name: item.name, avatarUrl: item.newAvatarUrl }));
  const cacheEpoch = await applyFriendAvatarUpdates(rawDb, updates, options?.emit);

  let localizedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  const results = orderedResults.map((item) => {
    if (item.result.status === "localized") localizedCount += 1;
    else if (item.result.status === "skipped") skippedCount += 1;
    else failedCount += 1;
    return item.result;
  });

  return { ok: true, localizedCount, skippedCount, failedCount, results, cacheEpoch };
}

export async function localizeFriendAvatars(
  c: RouterContext<ServerEnv>,
  ids: readonly number[],
  options?: { fetchImpl?: typeof fetch; emit?: PluginRuntimeContext["emit"] },
): Promise<LocalizeFriendAvatarsResponse> {
  return localizeFriendAvatarsByIds(
    {
      db: c.get("db"),
      rawDb: c.get("rawDb"),
      env: c.env,
      selfOrigin: new URL(c.req.url).origin,
      uploaderId: c.get("user")?.id ?? null,
      context: c,
    },
    ids,
    options,
  );
}
