import {
  apiRequest,
  type CompressedMediaResult,
  cachedGet,
  compressBlobToVariants,
  mutateJson,
  patchCache,
  patchCacheByPrefix,
  peekCache,
} from "@openrin/admin-sdk";
import type {
  AdminEntryDetailDTO,
  AdminEntryListItemDTO,
  BatchEntriesInput,
  BatchEntriesResponse,
  BatchTranslateEntriesInput,
  BatchTranslateEntriesResponse,
  BatchTranslateJobStatus,
  BatchTranslateStatusResponse,
  BatchTranslateStepInput,
  BatchTranslateStepResponse,
  EntryType,
  MediaAssetDTO,
  PatchTranslationRenderInput,
  UpsertEntryInput,
} from "@openrin/contracts";

export const entriesApi = {
  peekAdminEntries(type?: EntryType): { items: AdminEntryListItemDTO[] } | undefined {
    const qs = type ? `?type=${type}` : "";
    return peekCache<{ items: AdminEntryListItemDTO[] }>(`/api/v1/admin/entries${qs}`);
  },

  listAdminEntries(type?: EntryType, force = false): Promise<{ items: AdminEntryListItemDTO[] }> {
    const qs = type ? `?type=${type}` : "";
    return cachedGet(`/api/v1/admin/entries${qs}`, force);
  },

  getAdminEntry(id: number): Promise<AdminEntryDetailDTO> {
    return apiRequest<AdminEntryDetailDTO>(`/api/v1/admin/entries/${id}`);
  },

  createEntry(input: UpsertEntryInput): Promise<{ id: number; slug: string; cacheEpoch: number }> {
    return mutateJson("POST", "/api/v1/admin/entries", input, [
      "/api/v1/admin/entries",
      "/api/v1/admin/analytics/overview",
      "/api/v1/admin/media",
    ]);
  },

  updateEntry(
    id: number,
    input: UpsertEntryInput,
  ): Promise<{ id: number; slug: string; cacheEpoch: number }> {
    return mutateJson("PUT", `/api/v1/admin/entries/${id}`, input, [
      "/api/v1/admin/entries",
      "/api/v1/admin/analytics/overview",
      "/api/v1/admin/media",
    ]);
  },

  async deleteEntry(id: number): Promise<{ ok: boolean }> {
    const res = await mutateJson<{ ok: boolean }>(
      "DELETE",
      `/api/v1/admin/entries/${id}`,
      undefined,
      ["/api/v1/admin/analytics/overview", "/api/v1/admin/media"],
    );
    patchCacheByPrefix<{ items: AdminEntryListItemDTO[] }>("/api/v1/admin/entries", (prev) => ({
      items: prev.items.filter((item) => item.id !== id),
    }));
    return res;
  },

  async batchEntries(input: BatchEntriesInput): Promise<BatchEntriesResponse> {
    const res = await mutateJson<BatchEntriesResponse>(
      "POST",
      "/api/v1/admin/entries/batch",
      input,
      ["/api/v1/admin/analytics/overview", "/api/v1/admin/media"],
    );
    const affected = new Set(res.affectedIds.length > 0 ? res.affectedIds : input.ids);
    const nowIso = new Date().toISOString();
    patchCacheByPrefix<{ items: AdminEntryListItemDTO[] }>("/api/v1/admin/entries", (prev) => {
      if (input.action === "delete") {
        return { items: prev.items.filter((item) => !affected.has(item.id)) };
      }
      return {
        items: prev.items.map((item) => {
          if (!affected.has(item.id)) return item;
          switch (input.action) {
            case "publish":
              return {
                ...item,
                status: "published",
                publishedAt: item.publishedAt ?? nowIso,
                updatedAt: nowIso,
              };
            case "unpublish":
              return { ...item, status: "draft", updatedAt: nowIso };
            case "pin":
              return { ...item, pinned: true, updatedAt: nowIso };
            case "unpin":
              return { ...item, pinned: false, updatedAt: nowIso };
            default:
              return item;
          }
        }),
      };
    });
    return res;
  },

  patchTranslationRender(
    entryId: number,
    locale: string,
    input: PatchTranslationRenderInput,
  ): Promise<{ ok: boolean }> {
    return mutateJson(
      "PATCH",
      `/api/v1/admin/entries/${entryId}/translations/${encodeURIComponent(locale)}/render`,
      input,
      ["/api/v1/admin/entries"],
    );
  },

  startBatchTranslateEntries(
    input: BatchTranslateEntriesInput,
  ): Promise<BatchTranslateEntriesResponse> {
    return mutateJson("POST", "/api/v1/admin/entries/translate-batch", input, [
      "/api/v1/admin/entries",
    ]);
  },

  getBatchTranslateStatus(): Promise<BatchTranslateStatusResponse> {
    return apiRequest<BatchTranslateStatusResponse>("/api/v1/admin/entries/translate-batch/status");
  },

  runBatchTranslateStep(input: BatchTranslateStepInput): Promise<BatchTranslateStepResponse> {
    return mutateJson("POST", "/api/v1/admin/entries/translate-batch/step", input, [
      "/api/v1/admin/entries",
    ]);
  },

  cancelBatchTranslate(
    jobId?: string,
  ): Promise<{ ok: boolean; job: BatchTranslateJobStatus | null }> {
    return mutateJson("POST", "/api/v1/admin/entries/translate-batch/cancel", { jobId });
  },

  generateAiSummary(
    entryId: number,
    locale?: string,
    override?: { title?: string; contentMd?: string },
  ): Promise<{ ok: boolean; queued: boolean; aiSummary?: string; reason?: string }> {
    return apiRequest(`/api/v1/admin/entries/${entryId}/ai-summary`, {
      method: "POST",
      body: JSON.stringify({
        ...(locale ? { locale } : {}),
        ...(override?.title !== undefined ? { title: override.title } : {}),
        ...(override?.contentMd !== undefined ? { contentMd: override.contentMd } : {}),
      }),
    });
  },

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
      const compressed: CompressedMediaResult | null = await compressBlobToVariants(file);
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
};
