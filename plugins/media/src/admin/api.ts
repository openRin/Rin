import {
  apiRequest,
  type CompressedMediaResult,
  cachedGet,
  compressBlobToVariants,
  patchCache,
  peekCache,
} from "@openrin/admin-runtime";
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
import { encodeImageFileBlurHash } from "@openrin/ui/blurhash";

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
  peekMedia(): { items: MediaAssetDTO[] } | undefined {
    return peekCache<{ items: MediaAssetDTO[] }>("/api/v1/admin/media");
  },

  listMedia(force = false): Promise<{ items: MediaAssetDTO[] }> {
    return cachedGet("/api/v1/admin/media", force);
  },

  async uploadMedia(file: File): Promise<{ item: MediaAssetDTO }> {
    const [compressed, blurhashMeta] = await Promise.all([
      compressBlobToVariants(file).catch(() => null),
      encodeImageFileBlurHash(file).catch(() => null),
    ]);
    const blurhash = blurhashMeta?.hash || undefined;

    try {
      const presign = await apiRequest<PresignMediaUploadResponse>("/api/v1/admin/media/presign", {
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
        "/api/v1/admin/media/complete",
        {
          method: "POST",
          body: JSON.stringify({ completeToken: presign.completeToken }),
        },
      );
      patchCache<{ items: MediaAssetDTO[] }>("/api/v1/admin/media", (prev) => ({
        items: [completed.item, ...prev.items],
      }));
      return completed;
    } catch {
      // Fallback to multipart /upload when direct browser PUT (e.g. external S3 CORS) fails
    }

    const form = new FormData();
    form.append("file", file);
    if (blurhash) {
      form.append("blurhash", blurhash);
    }
    if (compressed) {
      if (compressed.width > 0 && compressed.height > 0) {
        form.append("width", String(compressed.width));
        form.append("height", String(compressed.height));
      }
      for (const v of compressed.variants) {
        form.append(`variant_${v.preset}`, v.file);
        form.append(`variant_${v.preset}_w`, String(v.width));
        form.append(`variant_${v.preset}_h`, String(v.height));
      }
    }

    const res = await apiRequest<{ item: MediaAssetDTO }>("/api/v1/admin/media/upload", {
      method: "POST",
      body: form,
    });
    patchCache<{ items: MediaAssetDTO[] }>("/api/v1/admin/media", (prev) => ({
      items: [res.item, ...prev.items],
    }));
    return res;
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
    for (const v of compressed.variants) {
      form.append(`variant_${v.preset}`, v.file);
      form.append(`variant_${v.preset}_w`, String(v.width));
      form.append(`variant_${v.preset}_h`, String(v.height));
    }
    const res = await apiRequest<{ ok: boolean; variants: MediaVariantDTO[] }>(
      `/api/v1/admin/media/${id}/variants`,
      {
        method: "POST",
        body: form,
      },
    );
    patchCache<{ items: MediaAssetDTO[] }>("/api/v1/admin/media", (prev) => ({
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
    return apiRequest<BatchMediaCompressStatusResponse>(
      "/api/v1/admin/media/compress-batch/status",
    );
  },

  startBatchMediaCompress(
    input: BatchMediaCompressInput = {},
  ): Promise<BatchMediaCompressResponse> {
    return apiRequest<BatchMediaCompressResponse>("/api/v1/admin/media/compress-batch", {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  async deleteMedia(id: number): Promise<{ ok: boolean }> {
    const res = await apiRequest<{ ok: boolean }>(`/api/v1/admin/media/${id}`, {
      method: "DELETE",
    });
    patchCache<{ items: MediaAssetDTO[] }>("/api/v1/admin/media", (prev) => ({
      items: prev.items.filter((item) => item.id !== id),
    }));
    return res;
  },

  async batchMedia(input: BatchMediaInput): Promise<BatchMediaResult> {
    const res = await apiRequest<BatchMediaResult>("/api/v1/admin/media/batch", {
      method: "POST",
      body: JSON.stringify(input),
    });
    if (res.mode !== "queue") {
      const removed = new Set(res.affectedIds.length > 0 ? res.affectedIds : input.ids);
      patchCache<{ items: MediaAssetDTO[] }>("/api/v1/admin/media", (prev) => ({
        items: prev.items.filter((item) => !removed.has(item.id)),
      }));
    }
    return res;
  },

  async cleanupUnusedMedia(): Promise<CleanupUnusedMediaResult> {
    const res = await apiRequest<CleanupUnusedMediaResult>("/api/v1/admin/media/cleanup-unused", {
      method: "POST",
    });
    if (res.mode !== "queue" && res.deletedIds.length > 0) {
      const removed = new Set(res.deletedIds);
      patchCache<{ items: MediaAssetDTO[] }>("/api/v1/admin/media", (prev) => ({
        items: prev.items.filter((item) => !removed.has(item.id)),
      }));
    }
    return res;
  },

  listUnexpectedMedia(force = false): Promise<UnexpectedMediaListResponse> {
    return cachedGet("/api/v1/admin/media/unexpected", force);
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
      `/api/v1/admin/media/blurhash-missing${qs ? `?${qs}` : ""}`,
    );
  },

  submitBlurhashBatch(
    items: Array<{ id: number; blurhash: string }>,
  ): Promise<BlurhashBatchResponse> {
    return apiRequest<BlurhashBatchResponse>("/api/v1/admin/media/blurhash-batch", {
      method: "POST",
      body: JSON.stringify({ items }),
    });
  },

  async deleteUnexpectedMedia(keys: string[]): Promise<DeleteUnexpectedMediaResponse> {
    const res = await apiRequest<DeleteUnexpectedMediaResponse>(
      "/api/v1/admin/media/unexpected/delete",
      {
        method: "POST",
        body: JSON.stringify({ keys }),
      },
    );
    const removed = new Set(res.deletedKeys);
    patchCache<UnexpectedMediaListResponse>("/api/v1/admin/media/unexpected", (prev) => ({
      ...prev,
      items: prev.items.filter((item) => !removed.has(item.key)),
      total: Math.max(0, prev.total - res.deletedCount),
    }));
    return res;
  },
};
