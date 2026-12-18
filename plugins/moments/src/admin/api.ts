import {
  apiRequest,
  cachedGet,
  mutateJson,
  patchCacheByPrefix,
  peekCache,
} from "@openrin/admin-runtime";
import type {
  BatchMomentsInput,
  BatchMomentsResponse,
  MomentDTO,
  UpsertMomentInput,
} from "@openrin/blog-core/contracts";

export const momentsApi = {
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

  peekMoment(id: number): MomentDTO | undefined {
    return this.peekMoments(50, 0)?.items.find((item) => item.id === id);
  },

  async getMoment(id: number): Promise<MomentDTO> {
    const res = await apiRequest<{ moment: MomentDTO }>(`/api/v1/moments/${id}`);
    return res.moment;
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
};
