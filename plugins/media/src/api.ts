import {
  apiRequest,
  type CompressedMediaResult,
  cachedGet,
  compressBlobToVariants,
  patchCache,
  peekCache,
} from "@openrin/admin-sdk";
import type {
  BatchMediaCompressInput,
  BatchMediaCompressResponse,
  BatchMediaCompressStatusResponse,
  BatchMediaInput,
  BatchMediaResponse,
  CleanupUnusedMediaResponse,
  DeleteUnexpectedMediaResponse,
  MediaAssetDTO,
  MediaVariantDTO,
  UnexpectedMediaListResponse,
} from "@openrin/contracts";

export const mediaApi = {
  peekMedia(): { items: MediaAssetDTO[] } | undefined {
    return peekCache<{ items: MediaAssetDTO[] }>("/api/v1/admin/media");
  },

  listMedia(force = false): Promise<{ items: MediaAssetDTO[] }> {
    return cachedGet("/api/v1/admin/media", force);
  },

  async uploadMedia(file: File): Promise<{ item: MediaAssetDTO }> {
    const form = new FormData();
    form.append("file", file);

    try {
      const compressed = await compressBlobToVariants(file);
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
    } catch {
      // Fall back cleanly to uploading original file if client-side compression fails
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

  async batchMedia(input: BatchMediaInput): Promise<BatchMediaResponse> {
    const res = await apiRequest<BatchMediaResponse>("/api/v1/admin/media/batch", {
      method: "POST",
      body: JSON.stringify(input),
    });
    const removed = new Set(res.affectedIds.length > 0 ? res.affectedIds : input.ids);
    patchCache<{ items: MediaAssetDTO[] }>("/api/v1/admin/media", (prev) => ({
      items: prev.items.filter((item) => !removed.has(item.id)),
    }));
    return res;
  },

  async cleanupUnusedMedia(): Promise<CleanupUnusedMediaResponse> {
    const res = await apiRequest<CleanupUnusedMediaResponse>("/api/v1/admin/media/cleanup-unused", {
      method: "POST",
    });
    const removed = new Set(res.deletedIds);
    patchCache<{ items: MediaAssetDTO[] }>("/api/v1/admin/media", (prev) => ({
      items: prev.items.filter((item) => !removed.has(item.id)),
    }));
    return res;
  },

  listUnexpectedMedia(force = false): Promise<UnexpectedMediaListResponse> {
    return cachedGet("/api/v1/admin/media/unexpected", force);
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
