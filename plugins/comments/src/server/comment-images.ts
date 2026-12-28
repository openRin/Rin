import { Buffer } from "node:buffer";
import type { CommentImageDTO, CommentImageUploadInput } from "@openrin/blog-core/contracts";
import { isMissingTableError } from "@openrin/core";
import { batchStatements, chunkArray } from "@openrin/db";
import { AppError } from "@openrin/server/errors";
import { sniffImageMimeFromBytes } from "@openrin/server/image-mime";
import { inPlaceholders } from "./comment-write-helpers.ts";
import {
  DEFAULT_COMMENT_IMAGE_MAX_COUNT,
  DEFAULT_COMMENT_IMAGE_MAX_SIZE_KB,
  MAX_COMMENT_IMAGE_MAX_COUNT,
  MAX_COMMENT_IMAGE_MAX_SIZE_KB,
  MIN_COMMENT_IMAGE_MAX_COUNT,
  MIN_COMMENT_IMAGE_MAX_SIZE_KB,
} from "./settings.ts";

export const ALLOWED_COMMENT_IMAGE_MIMES = new Set([
  "image/webp",
  "image/jpeg",
  "image/png",
  "image/gif",
]);
export const MAX_COMMENT_IMAGES_TOTAL_BYTES = 50 * 1024 * 1024;
export const MAX_COMMENT_POST_BODY_BYTES = 3_100_000;
export const COMMENT_IMAGE_RATE_LIMIT = 5;
export const COMMENT_IMAGE_RATE_WINDOW_SEC = 3600;
export const PUBLIC_COMMENT_IMAGE_CACHE_CONTROL =
  "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400";

// Canonical RFC 4648 base64 (non-empty, zero non-zero padding bits, case-sensitive).
const DATA_URL_RE =
  /^data:([iI][mM][aA][gG][eE]\/(?:[pP][nN][gG]|[jJ][pP][eE]?[gG]|[gG][iI][fF]|[wW][eE][bB][pP]));[bB][aA][sS][eE]64,((?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{4}|[A-Za-z0-9+/][AQgw]==|[A-Za-z0-9+/]{2}[AEIMQUYcgkosw048]=))$/;
const IMAGE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_LOCAL_RATE_LIMIT_KEYS = 2048;
const localImageRateWindows = new Map<string, number[]>();

export interface ParsedCommentImage {
  id: string;
  mimeType: string;
  sizeBytes: number;
  width: number;
  height: number;
  dataBase64: string;
}

export interface CommentImageMetaRow {
  id: string;
  comment_id: number;
  sort_order: number;
  mime_type: string;
  size_bytes: number;
  width: number;
  height: number;
}

export function checkLocalCommentImageRateLimit(
  key: string,
  limit = COMMENT_IMAGE_RATE_LIMIT,
  windowSec = COMMENT_IMAGE_RATE_WINDOW_SEC,
  nowMs = Date.now(),
): { allowed: boolean; retryAfterSec: number } {
  const windowMs = windowSec * 1000;
  const cutoff = nowMs - windowMs;
  if (localImageRateWindows.size >= MAX_LOCAL_RATE_LIMIT_KEYS) {
    for (const [k, stamps] of localImageRateWindows) {
      const alive = stamps.filter((ts) => ts > cutoff);
      if (alive.length === 0) localImageRateWindows.delete(k);
      else localImageRateWindows.set(k, alive);
    }
    while (localImageRateWindows.size >= MAX_LOCAL_RATE_LIMIT_KEYS) {
      const oldest = localImageRateWindows.keys().next().value;
      if (oldest === undefined) break;
      localImageRateWindows.delete(oldest);
    }
  }
  const active = (localImageRateWindows.get(key) ?? []).filter((ts) => ts > cutoff);
  localImageRateWindows.delete(key);
  if (active.length >= limit) {
    localImageRateWindows.set(key, active);
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((active[0]! + windowMs - nowMs) / 1000)),
    };
  }
  active.push(nowMs);
  localImageRateWindows.set(key, active);
  return { allowed: true, retryAfterSec: 0 };
}

export async function readBoundedJsonBody(req: Request, maxBytes: number): Promise<unknown> {
  const headerLen = Number.parseInt(req.headers.get("content-length") ?? "", 10);
  if (Number.isFinite(headerLen) && headerLen > maxBytes) {
    throw new AppError("VALIDATION_ERROR", 413, "comments.imagePayloadTooLarge");
  }
  if (!req.body) return null;
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value?.byteLength) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch((err) => {
          console.warn("[comments] failed to cancel oversized request stream:", err);
        });
        throw new AppError("VALIDATION_ERROR", 413, "comments.imagePayloadTooLarge");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(combined));
}

export const isValidCommentImageId = (id: string): boolean => IMAGE_ID_RE.test(id);
export const buildPublicCommentImageUrl = (id: string): string =>
  `/api/v1/comments/images/${encodeURIComponent(id)}`;
export const buildAdminCommentImageUrl = (id: string): string =>
  `/api/v1/admin/comments/images/${encodeURIComponent(id)}`;

export function mapCommentImageRow(
  row: CommentImageMetaRow,
  scope: "public" | "admin",
): CommentImageDTO {
  const dto: CommentImageDTO = {
    id: row.id,
    url: scope === "admin" ? buildAdminCommentImageUrl(row.id) : buildPublicCommentImageUrl(row.id),
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes ?? 0),
  };
  if (row.width > 0) dto.width = Number(row.width);
  if (row.height > 0) dto.height = Number(row.height);
  return dto;
}

export function groupCommentImageRows(
  rows: readonly CommentImageMetaRow[],
  scope: "public" | "admin",
): Map<number, CommentImageDTO[]> {
  const grouped = new Map<number, CommentImageDTO[]>();
  for (const row of rows) {
    const list = grouped.get(row.comment_id) ?? [];
    list.push(mapCommentImageRow(row, scope));
    grouped.set(row.comment_id, list);
  }
  return grouped;
}

function decodedBase64Length(b64: string): number {
  const pad = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  return Math.floor((b64.length * 3) / 4) - pad;
}

export function parseAndValidateCommentImages(
  rawImages: readonly CommentImageUploadInput[],
  maxCount = DEFAULT_COMMENT_IMAGE_MAX_COUNT,
  maxSizeKb = DEFAULT_COMMENT_IMAGE_MAX_SIZE_KB,
): ParsedCommentImage[] {
  const countVal = Number.isFinite(maxCount) ? maxCount : DEFAULT_COMMENT_IMAGE_MAX_COUNT;
  const sizeVal = Number.isFinite(maxSizeKb) ? maxSizeKb : DEFAULT_COMMENT_IMAGE_MAX_SIZE_KB;
  const safeMaxCount = Math.min(
    MAX_COMMENT_IMAGE_MAX_COUNT,
    Math.max(MIN_COMMENT_IMAGE_MAX_COUNT, Math.floor(countVal)),
  );
  const safeMaxBytes =
    Math.min(
      MAX_COMMENT_IMAGE_MAX_SIZE_KB,
      Math.max(MIN_COMMENT_IMAGE_MAX_SIZE_KB, Math.floor(sizeVal)),
    ) * 1024;
  if (rawImages.length > safeMaxCount) {
    throw new AppError("VALIDATION_ERROR", 400, "comments.imageCountExceeded", {
      params: { max: safeMaxCount },
    });
  }
  return rawImages.map((item) => {
    const match = DATA_URL_RE.exec(item.dataUrl.trim());
    if (!match) throw new AppError("VALIDATION_ERROR", 400, "comments.imageInvalidType");
    const rawMime = match[1]!.toLowerCase();
    const declaredMime = rawMime === "image/jpg" ? "image/jpeg" : rawMime;
    const rawBase64 = match[2]!;
    const estimatedLen = decodedBase64Length(rawBase64);
    if (estimatedLen < 12) throw new AppError("VALIDATION_ERROR", 400, "comments.imageInvalidType");
    if (estimatedLen > safeMaxBytes) {
      throw new AppError("VALIDATION_ERROR", 400, "comments.imageSizeExceeded", {
        params: { maxKb: Math.floor(safeMaxBytes / 1024) },
      });
    }
    const bytes = Buffer.from(rawBase64, "base64");
    const detected = sniffImageMimeFromBytes(bytes.subarray(0, 16));
    if (
      !detected ||
      detected.mimeType !== declaredMime ||
      !ALLOWED_COMMENT_IMAGE_MIMES.has(detected.mimeType)
    ) {
      throw new AppError("VALIDATION_ERROR", 400, "comments.imageInvalidType");
    }
    return {
      id: crypto.randomUUID(),
      mimeType: detected.mimeType,
      sizeBytes: bytes.byteLength,
      width: item.width ?? 0,
      height: item.height ?? 0,
      dataBase64: rawBase64,
    };
  });
}

export async function checkCommentImagesStorageQuota(
  rawDb: D1Database,
  incomingBytes: number,
): Promise<void> {
  let row: { total?: number | null } | null;
  try {
    row = await rawDb
      .prepare("SELECT COALESCE(SUM(size_bytes), 0) AS total FROM comment_images")
      .first<{ total?: number | null }>();
  } catch (err) {
    if (isMissingTableError(err)) {
      throw new AppError("SERVICE_UNAVAILABLE", 503, "comments.imageMigrationRequired");
    }
    throw err;
  }
  if (Number(row?.total ?? 0) + incomingBytes > MAX_COMMENT_IMAGES_TOTAL_BYTES) {
    throw new AppError("SERVICE_UNAVAILABLE", 503, "comments.imageStorageQuotaExceeded");
  }
}

export async function insertCommentImages(
  rawDb: D1Database,
  commentId: number,
  entryId: number,
  images: readonly ParsedCommentImage[],
  createdAt: string,
): Promise<CommentImageDTO[]> {
  if (images.length === 0) return [];
  const stmts = images.map((img, idx) =>
    rawDb
      .prepare(
        "INSERT INTO comment_images (id, comment_id, entry_id, sort_order, mime_type, size_bytes, width, height, data_base64, created_at) " +
          "SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COALESCE(SUM(size_bytes), 0) FROM comment_images) + ? <= ?",
      )
      .bind(
        img.id,
        commentId,
        entryId,
        idx,
        img.mimeType,
        img.sizeBytes,
        img.width,
        img.height,
        img.dataBase64,
        createdAt,
        img.sizeBytes,
        MAX_COMMENT_IMAGES_TOTAL_BYTES,
      ),
  );
  const results = await rawDb.batch(stmts);
  if (results.some((r) => Number(r?.meta?.changes ?? 0) === 0)) {
    await rawDb
      .prepare("DELETE FROM comment_images WHERE comment_id = ?")
      .bind(commentId)
      .run()
      .catch((err) => console.error("[comments] failed to clean partial images:", err));
    throw new AppError("SERVICE_UNAVAILABLE", 503, "comments.imageStorageQuotaExceeded");
  }
  return images.map((img, idx) =>
    mapCommentImageRow(
      {
        id: img.id,
        comment_id: commentId,
        sort_order: idx,
        mime_type: img.mimeType,
        size_bytes: img.sizeBytes,
        width: img.width,
        height: img.height,
      },
      "public",
    ),
  );
}

export async function loadCommentImagesByCommentIds(
  rawDb: D1Database,
  commentIds: readonly number[],
  scope: "public" | "admin",
): Promise<Map<number, CommentImageDTO[]>> {
  const uniqueIds = [...new Set(commentIds.filter((id) => Number.isFinite(id) && id >= 1))];
  if (uniqueIds.length === 0) return new Map();
  const stmts = chunkArray(uniqueIds, 80).map((chunk) =>
    rawDb
      .prepare(
        `SELECT id, comment_id, sort_order, mime_type, size_bytes, width, height FROM comment_images WHERE comment_id IN (${inPlaceholders(chunk.length)}) ORDER BY comment_id ASC, sort_order ASC, id ASC`,
      )
      .bind(...chunk),
  );
  try {
    const results = await batchStatements(rawDb, stmts, 50);
    const rows = results.flatMap((r) => (r.results ?? []) as CommentImageMetaRow[]);
    return groupCommentImageRows(rows, scope);
  } catch (err) {
    if (isMissingTableError(err)) return new Map();
    throw err;
  }
}

export function buildCommentImageResponse(
  mimeType: string,
  dataBase64: string,
  cacheControl: string,
): Response {
  const safeMime = ALLOWED_COMMENT_IMAGE_MIMES.has(mimeType)
    ? mimeType
    : "application/octet-stream";
  const bytes = Buffer.from(dataBase64, "base64");
  return new Response(bytes, {
    status: 200,
    headers: {
      "Content-Type": safeMime,
      "Content-Length": String(bytes.byteLength),
      "Cache-Control": cacheControl,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Content-Disposition": "inline",
    },
  });
}

export async function serveAdminCommentImage(rawDb: D1Database, id: string): Promise<Response> {
  if (!isValidCommentImageId(id)) throw new AppError("NOT_FOUND", 404, "comments.notFound");
  let row: { mime_type: string; data_base64: string } | null;
  try {
    row = await rawDb
      .prepare("SELECT mime_type, data_base64 FROM comment_images WHERE id = ? LIMIT 1")
      .bind(id)
      .first<{ mime_type: string; data_base64: string }>();
  } catch (err) {
    if (isMissingTableError(err)) throw new AppError("NOT_FOUND", 404, "comments.notFound");
    throw err;
  }
  if (!row) throw new AppError("NOT_FOUND", 404, "comments.notFound");
  return buildCommentImageResponse(row.mime_type, row.data_base64, "private, no-store");
}
