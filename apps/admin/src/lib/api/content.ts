import type {
  AdminCommentDTO,
  AdminEntryDetailDTO,
  AdminEntryListItemDTO,
  AdminFriendInput,
  AiTranslateInput,
  AiTranslateResponse,
  BatchCommentsInput,
  BatchCommentsResponse,
  BatchEntriesInput,
  BatchEntriesResponse,
  BatchFriendsInput,
  BatchFriendsResponse,
  BatchMediaCompressInput,
  BatchMediaCompressResponse,
  BatchMediaCompressStatusResponse,
  BatchMediaInput,
  BatchMediaResponse,
  BatchMomentsInput,
  BatchMomentsResponse,
  BatchTranslateEntriesInput,
  BatchTranslateEntriesResponse,
  BatchTranslateJobStatus,
  BatchTranslateStatusResponse,
  BatchTranslateStepInput,
  BatchTranslateStepResponse,
  CleanupUnusedMediaResponse,
  CommentStatus,
  EntryType,
  FriendDTO,
  MediaAssetDTO,
  MediaVariantDTO,
  MomentDTO,
  PatchTranslationRenderInput,
  StaleRendersResponse,
  UpdateFriendInput,
  UpsertEntryInput,
  UpsertMomentInput,
} from "@openrin/contracts";
import { invalidateCache, patchCache, patchCacheByPrefix, peekCache } from "../cache.ts";
import { type CompressedMediaResult, compressBlobToVariants } from "../image-compressor.ts";
import { apiRequest, cachedGet, mutateJson } from "./http.ts";

export const contentApi = {
  // Entries & Pages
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

  listStaleRenders(targetVersion?: number): Promise<StaleRendersResponse> {
    const qs = targetVersion ? `?targetVersion=${targetVersion}` : "";
    return apiRequest<StaleRendersResponse>(`/api/v1/admin/entries/stale-renders${qs}`);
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

  // Media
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

  // AI Summary & Translation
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

  aiTranslate(input: AiTranslateInput): Promise<AiTranslateResponse> {
    return apiRequest<AiTranslateResponse>("/api/v1/admin/ai/translate", {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  // Comments
  peekAdminComments(status?: CommentStatus): { items: AdminCommentDTO[] } | undefined {
    const qs = status ? `?status=${status}` : "";
    return peekCache<{ items: AdminCommentDTO[] }>(`/api/v1/admin/comments${qs}`);
  },

  listAdminComments(status?: CommentStatus, force = false): Promise<{ items: AdminCommentDTO[] }> {
    const qs = status ? `?status=${status}` : "";
    return cachedGet(`/api/v1/admin/comments${qs}`, force);
  },

  async moderateComment(
    id: number,
    status: CommentStatus,
  ): Promise<{ ok: boolean; status: CommentStatus }> {
    const res = await apiRequest<{ ok: boolean; status: CommentStatus }>(
      `/api/v1/admin/comments/${id}`,
      {
        method: "PATCH",
        body: JSON.stringify({ status }),
      },
    );
    patchCacheByPrefix<{ items: AdminCommentDTO[] }>("/api/v1/admin/comments", (prev, key) => {
      const queryStatus = key.includes("?status=") ? key.split("?status=")[1] : "";
      if (queryStatus && queryStatus !== status) {
        return { items: prev.items.filter((item) => item.id !== id) };
      }
      return {
        items: prev.items.map((item) => (item.id === id ? { ...item, status } : item)),
      };
    });
    invalidateCache("/api/v1/admin/analytics/overview");
    return res;
  },

  async deleteComment(id: number): Promise<{ ok: boolean }> {
    const res = await apiRequest<{ ok: boolean }>(`/api/v1/admin/comments/${id}`, {
      method: "DELETE",
    });
    patchCacheByPrefix<{ items: AdminCommentDTO[] }>("/api/v1/admin/comments", (prev) => ({
      items: prev.items
        .filter((item) => item.id !== id)
        .map((item) => (item.parentId === id ? { ...item, parentId: null } : item)),
    }));
    invalidateCache("/api/v1/admin/analytics/overview");
    return res;
  },

  async batchComments(input: BatchCommentsInput): Promise<BatchCommentsResponse> {
    const res = await apiRequest<BatchCommentsResponse>("/api/v1/admin/comments/batch", {
      method: "POST",
      body: JSON.stringify(input),
    });
    const affected = new Set(res.affectedIds.length > 0 ? res.affectedIds : input.ids);
    if (input.action === "delete") {
      patchCacheByPrefix<{ items: AdminCommentDTO[] }>("/api/v1/admin/comments", (prev) => ({
        items: prev.items
          .filter((item) => !affected.has(item.id))
          .map((item) =>
            item.parentId !== null && affected.has(item.parentId)
              ? { ...item, parentId: null }
              : item,
          ),
      }));
    } else {
      const nextStatus: CommentStatus = input.action === "approve" ? "approved" : "rejected";
      patchCacheByPrefix<{ items: AdminCommentDTO[] }>("/api/v1/admin/comments", (prev, key) => {
        const queryStatus = key.includes("?status=") ? key.split("?status=")[1] : "";
        if (queryStatus && queryStatus !== nextStatus) {
          return { items: prev.items.filter((item) => !affected.has(item.id)) };
        }
        return {
          items: prev.items.map((item) =>
            affected.has(item.id) ? { ...item, status: nextStatus } : item,
          ),
        };
      });
      invalidateCache(`/api/v1/admin/comments?status=${nextStatus}`);
    }
    invalidateCache("/api/v1/admin/analytics/overview");
    return res;
  },

  // Moments
  peekMoments(limit = 50, offset = 0): { items: MomentDTO[]; total: number } | undefined {
    return peekCache<{ items: MomentDTO[]; total: number }>(
      `/api/v1/moments?limit=${limit}&offset=${offset}`,
    );
  },

  listMoments(
    limit = 50,
    offset = 0,
    force = false,
  ): Promise<{ items: MomentDTO[]; total: number }> {
    return cachedGet(`/api/v1/moments?limit=${limit}&offset=${offset}`, force);
  },

  async createMoment(input: UpsertMomentInput): Promise<{ moment: MomentDTO }> {
    const res = await mutateJson<{ moment: MomentDTO }>("POST", "/api/v1/moments", input, [
      "/api/v1/admin/media",
    ]);
    patchCacheByPrefix<{ items: MomentDTO[]; total: number }>("/api/v1/moments", (prev) => ({
      items: [res.moment, ...prev.items],
      total: prev.total + 1,
    }));
    return res;
  },

  updateMoment(id: number, input: UpsertMomentInput): Promise<{ ok: boolean }> {
    return mutateJson("PATCH", `/api/v1/moments/${id}`, input, [
      "/api/v1/moments",
      "/api/v1/admin/media",
    ]);
  },

  async deleteMoment(id: number): Promise<{ ok: boolean }> {
    const res = await mutateJson<{ ok: boolean }>("DELETE", `/api/v1/moments/${id}`, undefined, [
      "/api/v1/admin/media",
    ]);
    patchCacheByPrefix<{ items: MomentDTO[]; total: number }>("/api/v1/moments", (prev) => ({
      items: prev.items.filter((item) => item.id !== id),
      total: Math.max(0, prev.total - 1),
    }));
    return res;
  },

  async batchMoments(input: BatchMomentsInput): Promise<BatchMomentsResponse> {
    const res = await mutateJson<BatchMomentsResponse>("POST", "/api/v1/moments/batch", input, [
      "/api/v1/admin/media",
    ]);
    const removed = new Set(res.affectedIds.length > 0 ? res.affectedIds : input.ids);
    patchCacheByPrefix<{ items: MomentDTO[]; total: number }>("/api/v1/moments", (prev) => ({
      items: prev.items.filter((item) => !removed.has(item.id)),
      total: Math.max(0, prev.total - res.affectedCount),
    }));
    return res;
  },

  // Friends
  peekAdminFriends(): { items: FriendDTO[] } | undefined {
    return peekCache<{ items: FriendDTO[] }>("/api/v1/admin/friends");
  },

  listAdminFriends(force = false): Promise<{ items: FriendDTO[] }> {
    return cachedGet("/api/v1/admin/friends", force);
  },

  async createFriend(input: AdminFriendInput): Promise<{ friend: FriendDTO }> {
    const res = await mutateJson<{ friend: FriendDTO }>("POST", "/api/v1/admin/friends", input, [
      "/api/v1/admin/analytics/overview",
      "/api/v1/admin/media",
    ]);
    patchCache<{ items: FriendDTO[] }>("/api/v1/admin/friends", (prev) => ({
      items: [res.friend, ...prev.items],
    }));
    return res;
  },

  async updateFriend(id: number, input: UpdateFriendInput): Promise<{ friend: FriendDTO }> {
    const res = await mutateJson<{ friend: FriendDTO }>(
      "PATCH",
      `/api/v1/admin/friends/${id}`,
      input,
      ["/api/v1/admin/analytics/overview", "/api/v1/admin/media"],
    );
    patchCache<{ items: FriendDTO[] }>("/api/v1/admin/friends", (prev) => ({
      items: prev.items.map((item) => (item.id === id ? res.friend : item)),
    }));
    return res;
  },

  async deleteFriend(id: number): Promise<{ ok: boolean }> {
    const res = await mutateJson<{ ok: boolean }>(
      "DELETE",
      `/api/v1/admin/friends/${id}`,
      undefined,
      ["/api/v1/admin/analytics/overview", "/api/v1/admin/media"],
    );
    patchCache<{ items: FriendDTO[] }>("/api/v1/admin/friends", (prev) => ({
      items: prev.items.filter((item) => item.id !== id),
    }));
    return res;
  },

  async batchFriends(input: BatchFriendsInput): Promise<BatchFriendsResponse> {
    const res = await mutateJson<BatchFriendsResponse>(
      "POST",
      "/api/v1/admin/friends/batch",
      input,
      ["/api/v1/admin/analytics/overview", "/api/v1/admin/media"],
    );
    const affected = new Set(res.affectedIds.length > 0 ? res.affectedIds : input.ids);
    patchCache<{ items: FriendDTO[] }>("/api/v1/admin/friends", (prev) => {
      if (input.action === "delete") {
        return { items: prev.items.filter((item) => !affected.has(item.id)) };
      }
      const status = input.action === "approve" ? "approved" : "rejected";
      return {
        items: prev.items.map((item) => (affected.has(item.id) ? { ...item, status } : item)),
      };
    });
    return res;
  },

  checkFriendsHealth(): Promise<{ checked: number }> {
    return mutateJson("POST", "/api/v1/admin/friends/check-health", undefined, [
      "/api/v1/admin/friends",
    ]);
  },
};
