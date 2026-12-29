import {
  type DeleteUnexpectedMediaResponse,
  DeleteUnexpectedMediaSchema,
  type InferOutput,
  type UnexpectedMediaFileDTO,
  type UnexpectedMediaListResponse,
} from "@openrin/contracts";
import type { Router } from "@openrin/contracts/router";
import { isAdmin, SETTING_KEYS } from "@openrin/core";
import { batchStatements, chunkArray } from "@openrin/db";
import type { RinEnv, ServerEnv } from "@openrin/server";
import { resolveR2Bucket } from "@openrin/server/bindings";
import { AppError, validateJson } from "@openrin/server/errors";
import type { StoredStorageConfig } from "@openrin/server/settings-store";
import {
  buildPublicBlobUrl,
  deleteStorageObjectsBatch,
  listStorageObjects,
  type StorageObjectInfo,
} from "@openrin/server/storage";
import { guessMimeFromKey, parseS3ConfigWithDefault } from "./storage-helpers.ts";

const UNEXPECTED_SCAN_MAX_OBJECTS = 5000;
const UNEXPECTED_SCAN_MAX_RAW_OBJECTS = 50000;
const UNEXPECTED_SCAN_MAX_PAGES = 100;
const D1_LOOKUP_BATCH_SIZE = 50;
const MISSING_MEDIA_VARIANTS_RE = /no such table:\s*media_variants\b/i;

function isInternalStorageKey(key: string): boolean {
  return key.startsWith("_rin_");
}

function isCandidateUnexpectedObject(key: string, sizeBytes: number): boolean {
  return !(key.endsWith("/") && sizeBytes === 0) && !isInternalStorageKey(key);
}

async function listUnexpectedCandidateObjects(
  env: RinEnv,
  s3Cfg: StoredStorageConfig,
  prefix: string,
): Promise<{
  items: StorageObjectInfo[];
  backend: "r2" | "s3" | "none";
  prefix: string;
  truncated: boolean;
}> {
  const r2 = resolveR2Bucket(env);
  if (r2) {
    const items: StorageObjectInfo[] = [];
    let cursor: string | undefined;
    let truncated = false;
    let rawScanned = 0;
    let pages = 0;

    while (
      items.length < UNEXPECTED_SCAN_MAX_OBJECTS &&
      rawScanned < UNEXPECTED_SCAN_MAX_RAW_OBJECTS &&
      pages < UNEXPECTED_SCAN_MAX_PAGES
    ) {
      const page = await r2.bucket.list({
        ...(prefix ? { prefix } : {}),
        ...(cursor ? { cursor } : {}),
        limit: Math.min(500, UNEXPECTED_SCAN_MAX_RAW_OBJECTS - rawScanned),
      });
      pages += 1;
      rawScanned += page.objects.length;

      let hitObjectLimit = false;
      for (const obj of page.objects) {
        if (!isCandidateUnexpectedObject(obj.key, obj.size)) continue;
        if (items.length >= UNEXPECTED_SCAN_MAX_OBJECTS) {
          hitObjectLimit = true;
          break;
        }
        items.push({
          key: obj.key,
          sizeBytes: obj.size,
          lastModified: obj.uploaded ? obj.uploaded.toISOString() : null,
          ...(obj.etag ? { etag: obj.etag } : {}),
          backend: "r2",
          url: buildPublicBlobUrl(s3Cfg, obj.key),
        });
      }

      if (hitObjectLimit) {
        truncated = true;
        break;
      }
      if (!page.truncated || !page.cursor) {
        truncated = false;
        break;
      }
      cursor = page.cursor;
      truncated = true;
    }

    return { items, backend: "r2", prefix, truncated };
  }

  const listed = await listStorageObjects(env, s3Cfg, {
    prefix,
    maxObjects: UNEXPECTED_SCAN_MAX_OBJECTS,
  });
  return {
    ...listed,
    items: listed.items.filter((obj) => isCandidateUnexpectedObject(obj.key, obj.sizeBytes)),
  };
}

async function lookupIndexedStorageKeys(
  rawDb: D1Database,
  keys: string[],
  extraStmts: readonly D1PreparedStatement[] = [],
): Promise<{ indexedKeys: Set<string>; extraResults: D1Result<unknown>[] }> {
  const indexedKeys = new Set<string>();
  if (keys.length === 0) {
    const extraResults =
      extraStmts.length > 0
        ? await batchStatements(rawDb, [...extraStmts], D1_LOOKUP_BATCH_SIZE)
        : [];
    return { indexedKeys, extraResults };
  }

  const keyChunks = chunkArray(keys, 80);
  const assetStmts = keyChunks.map((chunk) =>
    rawDb
      .prepare(`SELECT key FROM media_assets WHERE key IN (${chunk.map(() => "?").join(", ")})`)
      .bind(...chunk),
  );
  const variantStmts = keyChunks.map((chunk) =>
    rawDb
      .prepare(`SELECT key FROM media_variants WHERE key IN (${chunk.map(() => "?").join(", ")})`)
      .bind(...chunk),
  );

  let results: D1Result<unknown>[];
  let keyStmtCount = assetStmts.length + variantStmts.length;
  try {
    results = await batchStatements(
      rawDb,
      [...assetStmts, ...variantStmts, ...extraStmts],
      D1_LOOKUP_BATCH_SIZE,
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!MISSING_MEDIA_VARIANTS_RE.test(msg)) throw err;
    keyStmtCount = assetStmts.length;
    results = await batchStatements(rawDb, [...assetStmts, ...extraStmts], D1_LOOKUP_BATCH_SIZE);
  }

  for (let i = 0; i < keyStmtCount; i++) {
    for (const row of (results[i]?.results ?? []) as Array<{ key: string }>) {
      indexedKeys.add(row.key);
    }
  }
  return { indexedKeys, extraResults: results.slice(keyStmtCount) };
}

export function registerMediaUnexpectedRoutes(app: Router<ServerEnv>): void {
  app.get("/unexpected", async (c) => {
    const user = c.get("user")!;
    if (!isAdmin(user.role)) {
      throw new AppError("FORBIDDEN", 403, "common.insufficientPermissions");
    }
    const rawDb = c.get("rawDb");
    const s3Row = await rawDb
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(SETTING_KEYS.STORAGE_S3)
      .first<{ value_json?: string }>();
    const s3Cfg = parseS3ConfigWithDefault(s3Row?.value_json);
    const rawPrefix = c.req.query("prefix");
    const defaultPrefix = (s3Cfg.s3Folder ?? "").trim().replace(/^\/+|\/+$/g, "");
    const prefix =
      rawPrefix !== undefined
        ? rawPrefix.trim().replace(/^\/+/, "")
        : defaultPrefix
          ? `${defaultPrefix}/`
          : "";

    const listed = await listUnexpectedCandidateObjects(c.env, s3Cfg, prefix);
    const candidateObjects = listed.items;
    const candidateKeys = [...new Set(candidateObjects.map((obj) => obj.key))];
    const { indexedKeys } = await lookupIndexedStorageKeys(rawDb, candidateKeys);

    const items: UnexpectedMediaFileDTO[] = [];
    let totalBytes = 0;

    for (const obj of candidateObjects) {
      if (indexedKeys.has(obj.key)) continue;
      const guessed = guessMimeFromKey(obj.key);
      totalBytes += obj.sizeBytes;
      items.push({
        key: obj.key,
        url: obj.url,
        sizeBytes: obj.sizeBytes,
        lastModified: obj.lastModified,
        ...(obj.etag ? { etag: obj.etag } : {}),
        storageBackend: obj.backend,
        guessedMimeType: guessed.mimeType,
        isImage: guessed.isImage,
      });
    }

    return c.json({
      items,
      total: items.length,
      totalBytes,
      storageBackend: listed.backend,
      prefix: listed.prefix,
      truncated: listed.truncated,
    } satisfies UnexpectedMediaListResponse);
  });

  app.post(
    "/unexpected/delete",
    validateJson(DeleteUnexpectedMediaSchema, "media.invalidBatchPayload"),
    async (c) => {
      const user = c.get("user")!;
      if (!isAdmin(user.role)) {
        throw new AppError("FORBIDDEN", 403, "common.insufficientPermissions");
      }
      const rawDb = c.get("rawDb");
      const input = c.req.valid<InferOutput<typeof DeleteUnexpectedMediaSchema>>("json");
      const uniqueKeys = [...new Set(input.keys.map((k) => k.trim()).filter(Boolean))];
      for (const k of uniqueKeys) {
        if (k.startsWith("/") || k.includes("..")) {
          throw new AppError("VALIDATION_ERROR", 400, "media.invalidBatchPayload");
        }
      }

      const candidateDeleteKeys: string[] = [];
      const skippedIndexedKeys: string[] = [];
      for (const k of uniqueKeys) {
        if (isInternalStorageKey(k)) skippedIndexedKeys.push(k);
        else candidateDeleteKeys.push(k);
      }

      const s3Stmt = rawDb
        .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
        .bind(SETTING_KEYS.STORAGE_S3);
      const { indexedKeys: indexedSet, extraResults } = await lookupIndexedStorageKeys(
        rawDb,
        candidateDeleteKeys,
        [s3Stmt],
      );

      const toDelete: string[] = [];
      for (const k of candidateDeleteKeys) {
        if (indexedSet.has(k)) skippedIndexedKeys.push(k);
        else toDelete.push(k);
      }

      const s3Row = (extraResults[0]?.results?.[0] ?? null) as {
        value_json?: string;
      } | null;
      const s3Cfg = parseS3ConfigWithDefault(s3Row?.value_json);

      await deleteStorageObjectsBatch(c.env, s3Cfg, toDelete);

      return c.json({
        ok: true,
        deletedCount: toDelete.length,
        deletedKeys: toDelete,
        skippedIndexedKeys,
        freedBytes: 0,
      } satisfies DeleteUnexpectedMediaResponse);
    },
  );
}
