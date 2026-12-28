import {
  type DeleteUnexpectedMediaResponse,
  DeleteUnexpectedMediaSchema,
  type InferOutput,
  type UnexpectedMediaFileDTO,
  type UnexpectedMediaListResponse,
} from "@openrin/contracts";
import type { Router } from "@openrin/contracts/router";
import { isAdmin, SETTING_KEYS } from "@openrin/core";
import { chunkArray } from "@openrin/db";
import type { ServerEnv } from "@openrin/server";
import { AppError, validateJson } from "@openrin/server/errors";
import { deleteStorageObjectsBatch, listStorageObjects } from "@openrin/server/storage";
import { guessMimeFromKey, parseS3ConfigWithDefault } from "./storage-helpers.ts";

const UNEXPECTED_SCAN_MAX_OBJECTS = 5000;

function isInternalStorageKey(key: string): boolean {
  return key.startsWith("_rin_");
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

    const listed = await listStorageObjects(c.env, s3Cfg, {
      prefix,
      maxObjects: UNEXPECTED_SCAN_MAX_OBJECTS,
    });
    const candidateObjects = listed.items.filter(
      (obj) => !(obj.key.endsWith("/") && obj.sizeBytes === 0) && !isInternalStorageKey(obj.key),
    );
    const candidateKeys = [...new Set(candidateObjects.map((obj) => obj.key))];

    const indexedKeys = new Set<string>();
    if (candidateKeys.length > 0) {
      const keyChunks = chunkArray(candidateKeys, 80);
      const assetStmts = keyChunks.map((chunk) =>
        rawDb
          .prepare(`SELECT key FROM media_assets WHERE key IN (${chunk.map(() => "?").join(", ")})`)
          .bind(...chunk),
      );
      const variantStmts = keyChunks.map((chunk) =>
        rawDb
          .prepare(
            `SELECT key FROM media_variants WHERE key IN (${chunk.map(() => "?").join(", ")})`,
          )
          .bind(...chunk),
      );
      const batchRes = await rawDb.batch([...assetStmts, ...variantStmts]);
      for (const res of batchRes) {
        for (const row of (res?.results ?? []) as Array<{ key: string }>) {
          indexedKeys.add(row.key);
        }
      }
    }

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

      const chunks = chunkArray(candidateDeleteKeys, 80);
      const assetStmts = chunks.map((chunk) =>
        rawDb
          .prepare(`SELECT key FROM media_assets WHERE key IN (${chunk.map(() => "?").join(", ")})`)
          .bind(...chunk),
      );
      const variantStmts = chunks.map((chunk) =>
        rawDb
          .prepare(
            `SELECT key FROM media_variants WHERE key IN (${chunk.map(() => "?").join(", ")})`,
          )
          .bind(...chunk),
      );
      const s3Stmt = rawDb
        .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
        .bind(SETTING_KEYS.STORAGE_S3);

      const results = await rawDb.batch([...assetStmts, ...variantStmts, s3Stmt]);
      const indexedSet = new Set<string>();
      for (let i = 0; i < assetStmts.length + variantStmts.length; i++) {
        for (const row of (results[i]?.results ?? []) as Array<{ key: string }>) {
          indexedSet.add(row.key);
        }
      }

      const toDelete: string[] = [];
      for (const k of candidateDeleteKeys) {
        if (indexedSet.has(k)) skippedIndexedKeys.push(k);
        else toDelete.push(k);
      }

      const s3Row = (results[results.length - 1]?.results?.[0] ?? null) as {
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
