import {
  type BatchMediaCompressResponse,
  BatchMediaCompressSchema,
  type BatchMediaResponse,
  BatchMediaSchema,
  type CleanupUnusedMediaResponse,
  type DeleteUnexpectedMediaResponse,
  DeleteUnexpectedMediaSchema,
  type InferOutput,
  isCompressibleImageMime,
  MEDIA_VARIANT_PRESETS,
  type MediaVariantPreset,
  needsThumbnailGeneration,
  type UnexpectedMediaFileDTO,
  type UnexpectedMediaListResponse,
  UploadMediaJsonSchema,
} from "@openrin/contracts";
import { isAdmin, SETTING_KEYS } from "@openrin/core";
import { batchStatements, chunkArray, deleteRow, type TableRow } from "@openrin/db";
import {
  AppError,
  type BackgroundTaskPayload,
  compressAssetWithImagesBinding,
  DEFAULT_STORAGE_S3,
  deleteStorageObject,
  deleteStorageObjectsBatch,
  enqueueOrRunTaskBatch,
  type IncomingMediaVariant,
  isBatchMediaCompressJobActive,
  isGenericBinaryMime,
  listMediaWithReferenceCountsAndS3,
  listStorageObjects,
  MAX_UPLOAD_BYTES,
  parseIdParam,
  parseOptionalPagination,
  Router,
  readBatchMediaCompressJob,
  readResponseBytesLimited,
  requirePermission,
  resolveImagesBinding,
  resolveTaskQueue,
  type ServerEnv,
  type StoredStorageConfig,
  safeJsonParse,
  sniffImageMimeFromBytes,
  startBatchMediaCompressJob,
  storeMediaVariants,
  storeUploadedImage,
  validateJson,
} from "@openrin/server/plugin-helpers";

function parsePositiveDim(val: unknown): number | undefined {
  if (typeof val !== "string" && typeof val !== "number") return undefined;
  const num = Number.parseInt(String(val), 10);
  return Number.isFinite(num) && num > 0 && num <= 16384 ? num : undefined;
}

const ALLOWED_VARIANT_MIMES = new Set(["image/webp", "image/avif", "image/jpeg", "image/png"]);

function assertValidVariantFile(file: File): string {
  if (file.size <= 0 || file.size > MAX_UPLOAD_BYTES) {
    throw new AppError("VALIDATION_ERROR", 400, "media.fileSizeRange");
  }
  const mimeType = file.type || "image/webp";
  if (!ALLOWED_VARIANT_MIMES.has(mimeType)) {
    throw new AppError("VALIDATION_ERROR", 400, "media.unsupportedFileType");
  }
  return mimeType;
}

function assertContentLengthWithin(rawHeader: string | undefined, maxBytes: number): void {
  const contentLength = Number.parseInt(rawHeader ?? "", 10);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new AppError("VALIDATION_ERROR", 400, "media.fileSizeRange");
  }
}

async function parseVariantsFromBody(
  body: Record<string, unknown>,
): Promise<IncomingMediaVariant[]> {
  const result: IncomingMediaVariant[] = [];
  for (const spec of MEDIA_VARIANT_PRESETS) {
    const file = body[`variant_${spec.preset}`];
    if (file instanceof File && file.size > 0) {
      const mimeType = assertValidVariantFile(file);
      const w = parsePositiveDim(body[`variant_${spec.preset}_w`]) ?? spec.maxWidth;
      const h = parsePositiveDim(body[`variant_${spec.preset}_h`]) ?? w;
      result.push({
        preset: spec.preset,
        width: w,
        height: h,
        bytes: new Uint8Array(await file.arrayBuffer()),
        mimeType,
      });
    }
  }
  return result;
}

function isBlockedRemoteHost(hostname: string): boolean {
  const host = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local")
  ) {
    return true;
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    ) {
      return true;
    }
  }
  return false;
}

const EXT_TO_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  svg: "image/svg+xml",
  ico: "image/x-icon",
  json: "application/json",
  txt: "text/plain",
  md: "text/markdown",
  zip: "application/zip",
};

function guessMimeFromKey(key: string): { mimeType: string; isImage: boolean } {
  const dot = key.lastIndexOf(".");
  const ext = dot !== -1 ? key.slice(dot + 1).toLowerCase() : "";
  const mimeType = EXT_TO_MIME[ext] ?? "application/octet-stream";
  return { mimeType, isImage: mimeType.startsWith("image/") };
}

export function createMediaRoutes() {
  const app = new Router<ServerEnv>();
  app.use("*", requirePermission("media:upload"));

  app.get("/", async (c) => {
    const user = c.get("user")!;
    const pagination = parseOptionalPagination(c, { defaultLimit: 20, maxLimit: 100 });
    const { items, total } = await listMediaWithReferenceCountsAndS3(c.get("rawDb"), {
      ...(isAdmin(user.role) ? {} : { uploaderId: user.id }),
      limit: pagination?.limit ?? 200,
      offset: pagination?.offset ?? 0,
    });
    return c.json({ items, total });
  });

  app.post("/cleanup-unused", async (c) => {
    const user = c.get("user")!;
    const rawDb = c.get("rawDb");

    const activeJob = await readBatchMediaCompressJob(rawDb);
    if (isBatchMediaCompressJobActive(activeJob)) {
      throw new AppError("CONFLICT", 409, "media.compressInProgress");
    }

    const { items, s3Cfg } = await listMediaWithReferenceCountsAndS3(
      rawDb,
      isAdmin(user.role) ? { limit: 5000 } : { uploaderId: user.id, limit: 5000 },
    );
    const unused = items.filter((item) => (item.referenceCount ?? 0) === 0);
    if (unused.length === 0) {
      const emptyPayload: CleanupUnusedMediaResponse = {
        ok: true,
        deletedCount: 0,
        deletedIds: [],
        freedBytes: 0,
      };
      return c.json(emptyPayload);
    }

    for (const asset of unused) {
      const keysToDelete = [asset.key, ...(asset.variants?.map((v) => v.key) ?? [])];
      for (const storageKey of keysToDelete) {
        await deleteStorageObject(c.env, s3Cfg, storageKey, asset.storageBackend);
      }
    }

    await batchStatements(
      rawDb,
      unused.map((asset) => rawDb.prepare("DELETE FROM media_assets WHERE id = ?").bind(asset.id)),
    );

    const freedBytes = unused.reduce((acc, item) => acc + item.sizeBytes, 0);
    const payload: CleanupUnusedMediaResponse = {
      ok: true,
      deletedCount: unused.length,
      deletedIds: unused.map((item) => item.id),
      freedBytes,
    };
    return c.json(payload);
  });

  app.post("/upload", async (c) => {
    const user = c.get("user")!;
    const contentType = c.req.header("content-type") ?? "";

    if (contentType.includes("application/json")) {
      let jsonBody: unknown;
      try {
        jsonBody = await c.req.json();
      } catch {
        throw new AppError("VALIDATION_ERROR", 400, "media.fileFieldRequired");
      }
      const parsed = (await import("@openrin/contracts")).v.safeParse(
        UploadMediaJsonSchema,
        jsonBody,
      );
      if (!parsed.success) {
        throw new AppError("VALIDATION_ERROR", 400, "media.fileFieldRequired");
      }
      const input = parsed.output;
      if (!input.dataBase64 && !input.sourceUrl) {
        throw new AppError("VALIDATION_ERROR", 400, "media.fileFieldRequired");
      }

      let bytes: Uint8Array;
      let fallbackMime = input.mimeType?.split(";")[0]?.trim().toLowerCase() ?? "";
      let filename = input.filename?.trim() || "upload.png";

      if (input.dataBase64) {
        let b64 = input.dataBase64.trim();
        const dataUriMatch = /^data:([^;,]+);base64,(.+)$/i.exec(b64);
        if (dataUriMatch) {
          if (!fallbackMime) fallbackMime = dataUriMatch[1]!.trim().toLowerCase();
          b64 = dataUriMatch[2]!;
        }
        try {
          const bin = atob(b64);
          if (bin.length === 0 || bin.length > MAX_UPLOAD_BYTES) {
            throw new AppError("VALIDATION_ERROR", 400, "media.fileSizeRange");
          }
          bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) {
            bytes[i] = bin.charCodeAt(i);
          }
        } catch (err) {
          if (err instanceof AppError) throw err;
          throw new AppError("VALIDATION_ERROR", 400, "media.unsupportedFileType");
        }
      } else {
        let parsedUrl: URL;
        try {
          parsedUrl = new URL(input.sourceUrl!);
        } catch {
          throw new AppError("VALIDATION_ERROR", 400, "media.unsupportedFileType");
        }
        if (
          (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") ||
          isBlockedRemoteHost(parsedUrl.hostname)
        ) {
          throw new AppError("VALIDATION_ERROR", 400, "media.unsupportedFileType");
        }
        const remoteRes = await fetch(parsedUrl.toString(), { redirect: "follow" }).catch(
          () => null,
        );
        if (!remoteRes?.ok) {
          throw new AppError("BAD_REQUEST", 400, "media.uploadFailed");
        }
        if (!fallbackMime) {
          fallbackMime =
            remoteRes.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
        }
        const fetchedBytes = await readResponseBytesLimited(remoteRes, MAX_UPLOAD_BYTES);
        if (!fetchedBytes || fetchedBytes.byteLength === 0) {
          throw new AppError("VALIDATION_ERROR", 400, "media.fileSizeRange");
        }
        bytes = fetchedBytes;
        if (!input.filename) {
          const lastSeg = parsedUrl.pathname.split("/").pop();
          if (lastSeg) filename = lastSeg;
        }
      }

      const sniffed = sniffImageMimeFromBytes(bytes.subarray(0, 16));
      const mimeType =
        sniffed?.mimeType ?? (fallbackMime === "image/svg+xml" ? "image/svg+xml" : fallbackMime);
      if (!mimeType) {
        throw new AppError("VALIDATION_ERROR", 400, "media.unsupportedFileType");
      }

      const file = new File([bytes.buffer as ArrayBuffer], filename, { type: mimeType });
      const item = await storeUploadedImage(c, file, user.id, {
        width: input.width,
        height: input.height,
      });
      return c.json({ item }, 201);
    }

    assertContentLengthWithin(c.req.header("content-length"), MAX_UPLOAD_BYTES * 2);
    const body = await c.req.parseBody();
    const file = body.file;
    if (!(file instanceof File)) {
      throw new AppError("VALIDATION_ERROR", 400, "media.fileFieldRequired");
    }
    const width = parsePositiveDim(body.width);
    const height = parsePositiveDim(body.height);
    const pregeneratedVariants = await parseVariantsFromBody(body);
    const item = await storeUploadedImage(c, file, user.id, {
      width,
      height,
      pregeneratedVariants,
    });
    return c.json({ item }, 201);
  });

  app.get("/unexpected", async (c) => {
    const user = c.get("user")!;
    if (!isAdmin(user.role)) {
      throw new AppError("FORBIDDEN", 403, "common.insufficientPermissions");
    }
    const rawDb = c.get("rawDb");
    const [assetsRes, variantsRes, s3Res] = await rawDb.batch([
      rawDb.prepare("SELECT key FROM media_assets"),
      rawDb.prepare("SELECT key FROM media_variants"),
      rawDb
        .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
        .bind(SETTING_KEYS.STORAGE_S3),
    ]);

    const indexedKeys = new Set<string>();
    for (const row of (assetsRes?.results ?? []) as Array<{ key: string }>) {
      indexedKeys.add(row.key);
    }
    for (const row of (variantsRes?.results ?? []) as Array<{ key: string }>) {
      indexedKeys.add(row.key);
    }

    const s3Row = (s3Res?.results?.[0] ?? null) as { value_json?: string } | null;
    const s3Cfg = safeJsonParse<StoredStorageConfig>(s3Row?.value_json, DEFAULT_STORAGE_S3);
    const rawPrefix = c.req.query("prefix");
    const defaultPrefix = (s3Cfg.s3Folder ?? "").trim().replace(/^\/+|\/+$/g, "");
    const prefix =
      rawPrefix !== undefined
        ? rawPrefix.trim().replace(/^\/+/, "")
        : defaultPrefix
          ? `${defaultPrefix}/`
          : "";

    const listed = await listStorageObjects(c.env, s3Cfg, { prefix, maxObjects: 1000 });
    const items: UnexpectedMediaFileDTO[] = [];
    let totalBytes = 0;

    for (const obj of listed.items) {
      if (indexedKeys.has(obj.key)) continue;
      if (obj.key.endsWith("/") && obj.sizeBytes === 0) continue;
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

    const payload: UnexpectedMediaListResponse = {
      items,
      total: items.length,
      totalBytes,
      storageBackend: listed.backend,
      prefix: listed.prefix,
      truncated: listed.truncated,
    };
    return c.json(payload);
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

      const chunks = chunkArray(uniqueKeys, 80);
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

      const skippedIndexedKeys: string[] = [];
      const toDelete: string[] = [];
      for (const k of uniqueKeys) {
        if (indexedSet.has(k)) skippedIndexedKeys.push(k);
        else toDelete.push(k);
      }

      const s3Row = (results[results.length - 1]?.results?.[0] ?? null) as {
        value_json?: string;
      } | null;
      const s3Cfg = safeJsonParse<StoredStorageConfig>(s3Row?.value_json, DEFAULT_STORAGE_S3);

      await deleteStorageObjectsBatch(c.env, s3Cfg, toDelete);

      const payload: DeleteUnexpectedMediaResponse = {
        ok: true,
        deletedCount: toDelete.length,
        deletedKeys: toDelete,
        skippedIndexedKeys,
        freedBytes: 0,
      };
      return c.json(payload);
    },
  );

  app.post("/:id/variants", async (c) => {
    const user = c.get("user")!;
    const id = parseIdParam(c, "id", "media.invalidId");
    const db = c.get("db");

    const lookupBatch = await db.batch([
      db.prepare("SELECT * FROM media_assets WHERE id = ? LIMIT 1").bind(id),
      db
        .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
        .bind(SETTING_KEYS.STORAGE_S3),
    ]);
    const asset = lookupBatch[0]?.results?.[0] as TableRow<"media_assets"> | undefined;
    if (!asset) {
      throw new AppError("NOT_FOUND", 404, "media.notFound");
    }
    if (asset.uploader_id !== user.id && !isAdmin(user.role)) {
      throw new AppError("FORBIDDEN", 403, "media.cannotDeleteOther");
    }

    assertContentLengthWithin(c.req.header("content-length"), MAX_UPLOAD_BYTES * 2);
    const body = await c.req.parseBody();
    const incoming = await parseVariantsFromBody(body);
    if (incoming.length === 0 && body.file instanceof File && typeof body.preset === "string") {
      const preset = body.preset as MediaVariantPreset;
      if (MEDIA_VARIANT_PRESETS.some((p) => p.preset === preset)) {
        const mimeType = assertValidVariantFile(body.file);
        const w = parsePositiveDim(body.width) ?? 320;
        const h = parsePositiveDim(body.height) ?? w;
        incoming.push({
          preset,
          width: w,
          height: h,
          bytes: new Uint8Array(await body.file.arrayBuffer()),
          mimeType,
        });
      }
    }

    let s3Cfg: StoredStorageConfig | null = null;
    const rawS3 = (lookupBatch[1]?.results?.[0] as { value_json?: string } | undefined)?.value_json;
    if (rawS3) {
      try {
        s3Cfg = JSON.parse(rawS3) as StoredStorageConfig | null;
      } catch {
        s3Cfg = null;
      }
    }

    const rawDetectedMime =
      typeof body.detectedMimeType === "string"
        ? body.detectedMimeType.split(";")[0]?.trim().toLowerCase()
        : undefined;
    const validDetectedMime =
      rawDetectedMime &&
      isGenericBinaryMime(asset.mime_type) &&
      ["image/gif", "image/png", "image/jpeg", "image/webp", "image/avif"].includes(rawDetectedMime)
        ? rawDetectedMime
        : undefined;

    const variants = await storeMediaVariants(c.env, db, asset, incoming, {
      s3Cfg,
      sourceWidth: parsePositiveDim(body.sourceWidth),
      sourceHeight: parsePositiveDim(body.sourceHeight),
      detectedMimeType: validDetectedMime,
    });

    return c.json({ ok: true, variants });
  });

  app.get("/compress-batch/status", async (c) => {
    const job = await readBatchMediaCompressJob(c.get("rawDb"));
    return c.json({
      job,
      imagesBound: Boolean(resolveImagesBinding(c.env)),
      queueBound: Boolean(resolveTaskQueue(c.env)),
    });
  });

  app.post(
    "/compress-batch",
    validateJson(BatchMediaCompressSchema, "media.invalidCompressPayload"),
    async (c) => {
      const user = c.get("user")!;
      const rawDb = c.get("rawDb");
      const input = c.req.valid<InferOutput<typeof BatchMediaCompressSchema>>("json");
      const admin = isAdmin(user.role);

      const conds: string[] = [];
      const args: unknown[] = [];
      if (!admin) {
        conds.push("a.uploader_id = ?");
        args.push(user.id);
      }
      if (input.assetIds?.length) {
        conds.push(`a.id IN (${input.assetIds.map(() => "?").join(", ")})`);
        args.push(...input.assetIds);
      }
      const whereSql = conds.length > 0 ? `WHERE ${conds.join(" AND ")} ` : "";

      const candidatesRes = await rawDb
        .prepare(
          `SELECT a.id, a.mime_type, a.width, (SELECT COUNT(*) FROM media_variants mv WHERE mv.asset_id = a.id) AS variant_count FROM media_assets a ${whereSql}ORDER BY a.id DESC`,
        )
        .bind(...args)
        .all<{ id: number; mime_type: string; width: number | null; variant_count: number }>();

      const imagesBound = Boolean(resolveImagesBinding(c.env));
      const pendingIds = (candidatesRes.results ?? [])
        .filter((row) =>
          input.overwrite
            ? isCompressibleImageMime(row.mime_type, { allowAnimated: imagesBound }) ||
              isGenericBinaryMime(row.mime_type)
            : needsThumbnailGeneration(
                {
                  mimeType: row.mime_type,
                  width: row.width,
                  variantCount: Number(row.variant_count ?? 0),
                },
                { allowAnimated: imagesBound },
              ),
        )
        .map((row) => row.id);

      if (!imagesBound) {
        const browserPayload: BatchMediaCompressResponse = {
          ok: true,
          mode: "browser",
          jobId: "",
          totalAssets: pendingIds.length,
          pendingAssetIds: pendingIds,
        };
        return c.json(browserPayload);
      }

      const activeJob = await readBatchMediaCompressJob(rawDb);
      if (isBatchMediaCompressJobActive(activeJob)) {
        throw new AppError("CONFLICT", 409, "media.compressInProgress");
      }

      if (pendingIds.length === 0) {
        const emptyPayload: BatchMediaCompressResponse = {
          ok: true,
          mode: resolveTaskQueue(c.env) ? "queue" : "async",
          jobId: "",
          totalAssets: 0,
        };
        return c.json(emptyPayload);
      }

      const jobId = crypto.randomUUID();
      const expectedMode = resolveTaskQueue(c.env) ? "queue" : "async";
      await startBatchMediaCompressJob(rawDb, jobId, expectedMode, pendingIds.length);

      const tasks: BackgroundTaskPayload[] = pendingIds.map((assetId) => ({
        type: "media-compress",
        data: { assetId, overwrite: Boolean(input.overwrite), jobId },
      }));

      const mode = await enqueueOrRunTaskBatch(c.env, c.executionCtx, tasks, async (batchTasks) => {
        for (const task of batchTasks) {
          await compressAssetWithImagesBinding(c.env, rawDb, Number(task.data.assetId), {
            overwrite: task.data.overwrite === true,
            jobId,
          });
        }
      });

      const payload: BatchMediaCompressResponse = {
        ok: true,
        mode,
        jobId,
        totalAssets: pendingIds.length,
      };
      return c.json(payload, 202);
    },
  );

  app.post("/batch", validateJson(BatchMediaSchema, "media.invalidBatchPayload"), async (c) => {
    const user = c.get("user")!;
    const rawDb = c.get("rawDb");
    const activeJob = await readBatchMediaCompressJob(rawDb);
    if (isBatchMediaCompressJobActive(activeJob)) {
      throw new AppError("CONFLICT", 409, "media.compressInProgress");
    }

    const input = c.req.valid<InferOutput<typeof BatchMediaSchema>>("json");
    const uniqueIds = [...new Set(input.ids)];
    const admin = isAdmin(user.role);
    const chunks = chunkArray(uniqueIds, 80);

    const assetStmts = chunks.map((chunk) => {
      const placeholders = chunk.map(() => "?").join(", ");
      const args = admin ? chunk : [...chunk, user.id];
      return rawDb
        .prepare(
          `SELECT id, key, size_bytes, storage_backend FROM media_assets WHERE id IN (${placeholders})${admin ? "" : " AND uploader_id = ?"}`,
        )
        .bind(...args);
    });
    const variantStmts = chunks.map((chunk) => {
      const placeholders = chunk.map(() => "?").join(", ");
      return rawDb
        .prepare(`SELECT asset_id, key FROM media_variants WHERE asset_id IN (${placeholders})`)
        .bind(...chunk);
    });
    const s3Stmt = rawDb
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(SETTING_KEYS.STORAGE_S3);

    const lookupResults = await rawDb.batch([...assetStmts, ...variantStmts, s3Stmt]);
    const matchedAssets: Array<{
      id: number;
      key: string;
      size_bytes: number;
      storage_backend: "r2" | "s3";
    }> = [];
    for (let i = 0; i < assetStmts.length; i++) {
      for (const row of (lookupResults[i]?.results ?? []) as typeof matchedAssets) {
        matchedAssets.push(row);
      }
    }

    if (matchedAssets.length === 0) {
      return c.json({
        ok: true,
        action: input.action,
        affectedCount: 0,
        affectedIds: [],
        freedBytes: 0,
      } satisfies BatchMediaResponse);
    }

    const variantsByAsset = new Map<number, string[]>();
    for (let i = assetStmts.length; i < assetStmts.length + variantStmts.length; i++) {
      for (const row of (lookupResults[i]?.results ?? []) as Array<{
        asset_id: number;
        key: string;
      }>) {
        const list = variantsByAsset.get(row.asset_id) ?? [];
        list.push(row.key);
        variantsByAsset.set(row.asset_id, list);
      }
    }

    let s3Cfg: StoredStorageConfig | null = null;
    if (matchedAssets.some((asset) => asset.storage_backend === "s3")) {
      const rawS3 = (
        lookupResults[lookupResults.length - 1]?.results?.[0] as { value_json?: string } | undefined
      )?.value_json;
      if (rawS3) {
        try {
          s3Cfg = JSON.parse(rawS3) as StoredStorageConfig | null;
        } catch {
          s3Cfg = null;
        }
      }
    }

    for (const asset of matchedAssets) {
      const keysToDelete = [asset.key, ...(variantsByAsset.get(asset.id) ?? [])];
      for (const storageKey of keysToDelete) {
        await deleteStorageObject(c.env, s3Cfg, storageKey, asset.storage_backend);
      }
    }

    const matchedIds = matchedAssets.map((asset) => asset.id);
    await batchStatements(
      rawDb,
      chunkArray(matchedIds, 80).map((chunk) => {
        const placeholders = chunk.map(() => "?").join(", ");
        return rawDb
          .prepare(`DELETE FROM media_assets WHERE id IN (${placeholders})`)
          .bind(...chunk);
      }),
    );

    const freedBytes = matchedAssets.reduce((sum, item) => sum + item.size_bytes, 0);
    return c.json({
      ok: true,
      action: input.action,
      affectedCount: matchedAssets.length,
      affectedIds: matchedIds,
      freedBytes,
    } satisfies BatchMediaResponse);
  });

  app.delete("/:id", async (c) => {
    const user = c.get("user")!;
    const id = parseIdParam(c, "id", "media.invalidId");

    const db = c.get("db");
    const lookupBatch = await db.batch([
      db.prepare("SELECT * FROM media_assets WHERE id = ? LIMIT 1").bind(id),
      db
        .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
        .bind(SETTING_KEYS.STORAGE_S3),
    ]);
    const asset = lookupBatch[0]?.results?.[0] as TableRow<"media_assets"> | undefined;
    if (!asset) {
      throw new AppError("NOT_FOUND", 404, "media.notFound");
    }

    if (asset.uploader_id !== user.id && !isAdmin(user.role)) {
      throw new AppError("FORBIDDEN", 403, "media.cannotDeleteOther");
    }

    let variantKeys: string[] = [];
    try {
      const variantsRes = await db
        .prepare("SELECT key FROM media_variants WHERE asset_id = ?")
        .bind(id)
        .all<{ key: string }>();
      variantKeys = (variantsRes.results ?? []).map((r) => r.key);
    } catch {
      variantKeys = [];
    }

    let s3Cfg: StoredStorageConfig | null = null;
    if (asset.storage_backend === "s3") {
      const rawS3 = (lookupBatch[1]?.results?.[0] as { value_json?: string } | undefined)
        ?.value_json;
      if (rawS3) {
        try {
          s3Cfg = JSON.parse(rawS3) as StoredStorageConfig | null;
        } catch {
          s3Cfg = null;
        }
      }
    }

    for (const storageKey of [asset.key, ...variantKeys]) {
      await deleteStorageObject(c.env, s3Cfg, storageKey, asset.storage_backend);
    }

    await deleteRow(db, "media_assets", { id });
    return c.json({ ok: true });
  });

  return app;
}
