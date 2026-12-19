import {
  apiRequest,
  cachedGet,
  mutateJson,
  patchCacheByPrefix,
  peekCache,
} from "@openrin/admin-runtime";
import { adminMediaApi } from "@openrin/blog-admin";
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
  CategoryDTO,
  EntryType,
  PatchTranslationRenderInput,
  StaleRendersResponse,
  TagDTO,
  UpsertEntryInput,
} from "@openrin/blog-core/contracts";
import type { MediaAssetDTO } from "@openrin/contracts";

function buildAdminEntriesPath(type?: EntryType, limit?: number, offset?: number): string {
  const params = new URLSearchParams();
  if (type) params.set("type", type);
  if (limit !== undefined) params.set("limit", String(limit));
  if (offset !== undefined) params.set("offset", String(offset));
  const qs = params.toString();
  return qs ? `/api/v1/admin/entries?${qs}` : "/api/v1/admin/entries";
}

export const entriesApi = {
  peekAdminEntries(
    type?: EntryType,
    limit?: number,
    offset?: number,
  ): { items: AdminEntryListItemDTO[]; total?: number } | undefined {
    return peekCache<{ items: AdminEntryListItemDTO[]; total?: number }>(
      buildAdminEntriesPath(type, limit, offset),
    );
  },

  listAdminEntries(
    type?: EntryType,
    force = false,
    limit?: number,
    offset?: number,
  ): Promise<{ items: AdminEntryListItemDTO[]; total?: number }> {
    return cachedGet(buildAdminEntriesPath(type, limit, offset), force);
  },

  getAdminEntry(id: number): Promise<AdminEntryDetailDTO> {
    return apiRequest<AdminEntryDetailDTO>(`/api/v1/admin/entries/${id}`);
  },

  createEntry(input: UpsertEntryInput): Promise<{ id: number; slug: string; cacheEpoch: number }> {
    return mutateJson("POST", "/api/v1/admin/entries", input, [
      "/api/v1/admin/entries",
      "/api/v1/admin/analytics/overview",
      "/api/v1/admin/media",
      "/api/v1/tags",
      "/api/v1/admin/categories",
      "/api/v1/categories",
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
      "/api/v1/tags",
      "/api/v1/admin/categories",
      "/api/v1/categories",
    ]);
  },

  async deleteEntry(id: number): Promise<{ ok: boolean }> {
    const res = await mutateJson<{ ok: boolean }>(
      "DELETE",
      `/api/v1/admin/entries/${id}`,
      undefined,
      ["/api/v1/admin/analytics/overview", "/api/v1/admin/media"],
    );
    patchCacheByPrefix<{ items: AdminEntryListItemDTO[]; total?: number }>(
      "/api/v1/admin/entries",
      (prev) => {
        const nextItems = prev.items.filter((item) => item.id !== id);
        const removed = prev.items.length - nextItems.length;
        return {
          items: nextItems,
          ...(prev.total !== undefined
            ? { total: Math.max(0, prev.total - (removed > 0 ? removed : 1)) }
            : {}),
        };
      },
    );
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
    patchCacheByPrefix<{ items: AdminEntryListItemDTO[]; total?: number }>(
      "/api/v1/admin/entries",
      (prev) => {
        if (input.action === "delete") {
          const nextItems = prev.items.filter((item) => !affected.has(item.id));
          return {
            items: nextItems,
            ...(prev.total !== undefined
              ? { total: Math.max(0, prev.total - (res.affectedCount || affected.size)) }
              : {}),
          };
        }
        return {
          ...(prev.total !== undefined ? { total: prev.total } : {}),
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
      },
    );
    return res;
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

  listStaleRenders(opts?: {
    summaryOnly?: boolean;
    limit?: number;
    offset?: number;
  }): Promise<StaleRendersResponse> {
    const params = new URLSearchParams();
    if (opts?.summaryOnly) params.set("summaryOnly", "1");
    if (opts?.limit !== undefined) params.set("limit", String(opts.limit));
    if (opts?.offset !== undefined) params.set("offset", String(opts.offset));
    const qs = params.toString();
    return apiRequest<StaleRendersResponse>(
      `/api/v1/admin/entries/stale-renders${qs ? `?${qs}` : ""}`,
    );
  },

  patchTranslationRender(
    entryId: number,
    locale: string,
    payload: PatchTranslationRenderInput,
  ): Promise<{ ok: boolean; cacheEpoch: number }> {
    return mutateJson(
      "PATCH",
      `/api/v1/admin/entries/${entryId}/translations/${encodeURIComponent(locale)}/render`,
      payload,
    );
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

  listPublicTags(force = false): Promise<{ items: TagDTO[] }> {
    return cachedGet<{ items: TagDTO[] }>("/api/v1/tags", force);
  },

  listCategories(force = false): Promise<{ items: CategoryDTO[]; tree: CategoryDTO[] }> {
    return cachedGet<{ items: CategoryDTO[]; tree: CategoryDTO[] }>(
      "/api/v1/admin/categories",
      force,
    );
  },

  peekMedia(): { items: MediaAssetDTO[] } | undefined {
    return adminMediaApi.peekMedia();
  },

  listMedia(force = false): Promise<{ items: MediaAssetDTO[] }> {
    return adminMediaApi.listMedia(force);
  },

  uploadMedia(file: File): Promise<{ item: MediaAssetDTO }> {
    return adminMediaApi.uploadMedia(file);
  },
};
