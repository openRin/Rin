import {
  apiRequest,
  type CompressedMediaResult,
  cachedGet,
  compressBlobToVariants,
  patchCache,
} from "@openrin/admin-runtime";
import { adminMediaApi } from "@openrin/blog-admin";
import type {
  BatchMediaCompressInput,
  BatchMediaCompressResponse,
  BatchMediaCompressStatusResponse,
  BatchMediaInput,
  BatchMediaResponse,
  CleanupUnusedMediaResponse,
  CompleteMediaUploadResponse,
  DeleteUnexpectedMediaResponse,
  MediaAssetDTO,
  MediaVariantDTO,
  PresignMediaUploadResponse,
  UnexpectedMediaListResponse,
} from "@openrin/contracts";
import { type BlurHashMeta, encodeImageFileBlurHash } from "@openrin/ui/blurhash";

const MEDIA_LIST_KEY = "/api/v1/admin/media";

function prependMediaCache(item: MediaAssetDTO): void {
  patchCache<{ items: MediaAssetDTO[]; total?: number }>(MEDIA_LIST_KEY, (prev) => ({
    items: [item, ...prev.items],
    ...(typeof prev.total === "number" ? { total: prev.total + 1 } : {}),
  }));
}

function removeFromMediaCache(ids: Iterable<number>): void {
  const removed = new Set(ids);
  if (removed.size === 0) return;
  patchCache<{ items: MediaAssetDTO[]; total?: number }>(MEDIA_LIST_KEY, (prev) => {
    const items = prev.items.filter((item) => !removed.has(item.id));
    const removedCount = prev.items.length - items.length;
    return {
      items,
      ...(typeof prev.total === "number" ? { total: Math.max(0, prev.total - removedCount) } : {}),
    };
  });
}

function appendVariantsToForm(form: FormData, compressed: CompressedMediaResult): void {
  for (const v of compressed.variants) {
    form.append(`variant_${v.preset}`, v.file);
    form.append(`variant_${v.preset}_w`, String(v.width));
    form.append(`variant_${v.preset}_h`, String(v.height));
  }
}

export type BatchMediaResult = BatchMediaResponse & {
  mode?: "sync" | "queue";
  queuedCount?: number;
  deletedCount?: number;
};

export type CleanupUnusedMediaResult = CleanupUnusedMediaResponse & {
  mode?: "sync" | "queue";
  queuedCount?: number;
};

export interface BlurhashMissingItemDTO {
  id: number;
  url: string;
  mimeType: string;
  width: number | null;
  height: number | null;
}

export interface BlurhashMissingResponse {
  items: BlurhashMissingItemDTO[];
  totalMissing: number;
  schemaReady: boolean;
}

export interface BlurhashBatchResponse {
  ok: boolean;
  updatedCount: number;
  skippedCount: number;
}

export const mediaApi = {
  peekMedia(): { items: MediaAssetDTO[]; total?: number } | undefined {
    return adminMediaApi.peekMedia();
  },

  listMedia(force = false): Promise<{ items: MediaAssetDTO[]; total?: number }> {
    return adminMediaApi.listMedia(force);
  },

  async uploadMedia(
    file: File,
  ): Promise<{ item: MediaAssetDTO; blurhashMeta: BlurHashMeta | null }> {
    const [compressed, blurhashMeta] = await Promise.all([
      compressBlobToVariants(file).catch(() => null),
      encodeImageFileBlurHash(file).catch(() => null),
    ]);
    const blurhash = blurhashMeta?.hash || undefined;

    try {
      const presign = await apiRequest<PresignMediaUploadResponse>(`${MEDIA_LIST_KEY}/presign`, {
        method: "POST",
        body: JSON.stringify({
          filename: file.name,
          contentType: file.type || "application/octet-stream",
          sizeBytes: file.size,
          ...(compressed && compressed.width > 0 && compressed.height > 0
            ? { width: compressed.width, height: compressed.height }
            : {}),
          ...(blurhash ? { blurhash } : {}),
          ...(compressed && compressed.variants.length > 0
            ? {
                variants: compressed.variants.map((v) => ({
                  preset: v.preset,
                  width: v.width,
                  height: v.height,
                  contentType: v.file.type || "image/webp",
                  sizeBytes: v.file.size,
                })),
              }
            : {}),
        }),
      });

      const uploadOne = async (url: string, headers: Record<string, string>, body: Blob) => {
        const putRes = await fetch(url, {
          method: "PUT",
          headers,
          body,
          ...(url.startsWith("/") ? { credentials: "include" as const } : {}),
        });
        if (!putRes.ok) {
          throw new Error(`Signed upload failed (${putRes.status})`);
        }
      };

      const uploads: Array<Promise<void>> = [uploadOne(presign.uploadUrl, presign.headers, file)];
      if (compressed && presign.variants.length > 0) {
        const variantMap = new Map(compressed.variants.map((v) => [v.preset, v]));
        for (const target of presign.variants) {
          const matched = variantMap.get(target.preset);
          if (matched) {
            uploads.push(uploadOne(target.uploadUrl, target.headers, matched.file));
          }
        }
      }
      await Promise.all(uploads);

      const completed = await apiRequest<CompleteMediaUploadResponse>(
        `${MEDIA_LIST_KEY}/complete`,
        {
          method: "POST",
          body: JSON.stringify({ completeToken: presign.completeToken }),
        },
      );
      prependMediaCache(completed.item);
      return { ...completed, blurhashMeta };
    } catch {
      // Fallback to multipart /upload when direct browser PUT (e.g. external S3 CORS) fails
    }

    const form = new FormData();
    form.append("file", file);
    if (blurhash) form.append("blurhash", blurhash);
    if (compressed) {
      if (compressed.width > 0 && compressed.height > 0) {
        form.append("width", String(compressed.width));
        form.append("height", String(compressed.height));
      }
      appendVariantsToForm(form, compressed);
    }

    const res = await apiRequest<{ item: MediaAssetDTO }>(`${MEDIA_LIST_KEY}/upload`, {
      method: "POST",
      body: form,
    });
    prependMediaCache(res.item);
    return { ...res, blurhashMeta };
  },

  async uploadMediaVariants(
    id: number,
    compressed: CompressedMediaResult,
  ): Promise<{ ok: boolean; variants: MediaVariantDTO[] }> {
    const form = new FormData();
    if (compressed.width > 0 && compressed.height > 0) {
      form.append("sourceWidth", String(compressed.width));
      form.append("sourceHeight", String(compressed.height));
    }
    if (compressed.detectedMimeType) {
      form.append("detectedMimeType", compressed.detectedMimeType);
    }
    appendVariantsToForm(form, compressed);
    const res = await apiRequest<{ ok: boolean; variants: MediaVariantDTO[] }>(
      `${MEDIA_LIST_KEY}/${id}/variants`,
      {
        method: "POST",
        body: form,
      },
    );
    patchCache<{ items: MediaAssetDTO[]; total?: number }>(MEDIA_LIST_KEY, (prev) => ({
      ...prev,
      items: prev.items.map((item) =>
        item.id === id
          ? {
              ...item,
              ...(compressed.width > 0 ? { width: compressed.width } : {}),
              ...(compressed.height > 0 ? { height: compressed.height } : {}),
              ...(compressed.detectedMimeType ? { mimeType: compressed.detectedMimeType } : {}),
              variants: res.variants,
            }
          : item,
      ),
    }));
    return res;
  },

  getBatchMediaCompressStatus(): Promise<BatchMediaCompressStatusResponse> {
    return apiRequest<BatchMediaCompressStatusResponse>(`${MEDIA_LIST_KEY}/compress-batch/status`);
  },

  startBatchMediaCompress(
    input: BatchMediaCompressInput = {},
  ): Promise<BatchMediaCompressResponse> {
    return apiRequest<BatchMediaCompressResponse>(`${MEDIA_LIST_KEY}/compress-batch`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  async deleteMedia(id: number): Promise<{ ok: boolean }> {
    const res = await apiRequest<{ ok: boolean }>(`${MEDIA_LIST_KEY}/${id}`, {
      method: "DELETE",
    });
    removeFromMediaCache([id]);
    return res;
  },

  async batchMedia(input: BatchMediaInput): Promise<BatchMediaResult> {
    const res = await apiRequest<BatchMediaResult>(`${MEDIA_LIST_KEY}/batch`, {
      method: "POST",
      body: JSON.stringify(input),
    });
    if (res.mode !== "queue") {
      removeFromMediaCache(res.affectedIds.length > 0 ? res.affectedIds : input.ids);
    }
    return res;
  },

  async cleanupUnusedMedia(): Promise<CleanupUnusedMediaResult> {
    const res = await apiRequest<CleanupUnusedMediaResult>(`${MEDIA_LIST_KEY}/cleanup-unused`, {
      method: "POST",
    });
    if (res.mode !== "queue" && res.deletedIds.length > 0) {
      removeFromMediaCache(res.deletedIds);
    }
    return res;
  },

  listUnexpectedMedia(force = false): Promise<UnexpectedMediaListResponse> {
    return cachedGet(`${MEDIA_LIST_KEY}/unexpected`, force);
  },

  getMissingBlurhashes(params?: {
    limit?: number;
    afterId?: number;
  }): Promise<BlurhashMissingResponse> {
    const query = new URLSearchParams();
    if (params?.limit) query.set("limit", String(params.limit));
    if (params?.afterId && params.afterId > 0) query.set("afterId", String(params.afterId));
    const qs = query.toString();
    return apiRequest<BlurhashMissingResponse>(
      `${MEDIA_LIST_KEY}/blurhash-missing${qs ? `?${qs}` : ""}`,
    );
  },

  submitBlurhashBatch(
    items: Array<{ id: number; blurhash: string }>,
  ): Promise<BlurhashBatchResponse> {
    return apiRequest<BlurhashBatchResponse>(`${MEDIA_LIST_KEY}/blurhash-batch`, {
      method: "POST",
      body: JSON.stringify({ items }),
    });
  },

  async deleteUnexpectedMedia(keys: string[]): Promise<DeleteUnexpectedMediaResponse> {
    const res = await apiRequest<DeleteUnexpectedMediaResponse>(
      `${MEDIA_LIST_KEY}/unexpected/delete`,
      {
        method: "POST",
        body: JSON.stringify({ keys }),
      },
    );
    const removed = new Set(res.deletedKeys);
    patchCache<UnexpectedMediaListResponse>(`${MEDIA_LIST_KEY}/unexpected`, (prev) => ({
      ...prev,
      items: prev.items.filter((item) => !removed.has(item.key)),
      total: Math.max(0, prev.total - res.deletedCount),
    }));
    return res;
  },
};
