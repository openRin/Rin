import {
  apiRequest,
  cachedGet,
  invalidateCache,
  patchCacheByPrefix,
  peekCache,
} from "@openrin/admin-runtime";
import type {
  AdminCommentDTO,
  AdminCommentEntrySummaryDTO,
  BatchCommentsInput,
  BatchCommentsResponse,
  CommentStatus,
  ModerateCommentInput,
} from "@openrin/blog-core/contracts";

interface AdminCommentsListParams {
  status?: CommentStatus;
  entryId?: number;
  limit?: number;
  offset?: number;
}

function buildAdminCommentsPath(params?: AdminCommentsListParams): string {
  const qs = new URLSearchParams();
  if (params?.status) qs.set("status", params.status);
  if (params?.entryId !== undefined && params.entryId >= 1) {
    qs.set("entryId", String(params.entryId));
  }
  if (params?.limit !== undefined) qs.set("limit", String(params.limit));
  if (params?.offset !== undefined) qs.set("offset", String(params.offset));
  const str = qs.toString();
  return str ? `/api/v1/admin/comments?${str}` : "/api/v1/admin/comments";
}

function getCacheQueryStatus(key: string): string {
  const qIdx = key.indexOf("?");
  if (qIdx === -1) return "";
  return new URLSearchParams(key.slice(qIdx + 1)).get("status") ?? "";
}

export const commentsApi = {
  peekAdminComments(
    params?: AdminCommentsListParams,
  ): { items: AdminCommentDTO[]; total?: number } | undefined {
    return peekCache<{ items: AdminCommentDTO[]; total?: number }>(buildAdminCommentsPath(params));
  },

  listAdminComments(
    params?: AdminCommentsListParams,
    force = false,
  ): Promise<{ items: AdminCommentDTO[]; total?: number }> {
    return cachedGet(buildAdminCommentsPath(params), force);
  },

  peekAdminCommentEntries(): { items: AdminCommentEntrySummaryDTO[] } | undefined {
    return peekCache<{ items: AdminCommentEntrySummaryDTO[] }>("/api/v1/admin/comments/entries");
  },

  listAdminCommentEntries(force = false): Promise<{ items: AdminCommentEntrySummaryDTO[] }> {
    return cachedGet("/api/v1/admin/comments/entries", force);
  },

  async updateComment(
    id: number,
    patch: ModerateCommentInput,
  ): Promise<{ ok: boolean; status: CommentStatus; content: string }> {
    const res = await apiRequest<{ ok: boolean; status: CommentStatus; content: string }>(
      `/api/v1/admin/comments/${id}`,
      {
        method: "PATCH",
        body: JSON.stringify(patch),
      },
    );
    patchCacheByPrefix<{ items: AdminCommentDTO[]; total?: number }>(
      "/api/v1/admin/comments",
      (prev, key) => {
        if (key.startsWith("/api/v1/admin/comments/entries")) return prev;
        return {
          ...(prev.total !== undefined ? { total: prev.total } : {}),
          items: prev.items.map((item) =>
            item.id === id
              ? {
                  ...item,
                  ...(patch.status !== undefined ? { status: patch.status } : {}),
                  ...(patch.content !== undefined ? { content: patch.content } : {}),
                  ...(patch.guestName !== undefined && !item.isRegisteredUser
                    ? { authorName: patch.guestName || "Guest" }
                    : {}),
                  ...(patch.guestEmail !== undefined ? { guestEmail: patch.guestEmail } : {}),
                  ...(patch.guestWebsite !== undefined
                    ? { authorWebsite: patch.guestWebsite || null }
                    : {}),
                }
              : item,
          ),
        };
      },
    );
    invalidateCache("/api/v1/admin/comments/entries");
    invalidateCache("/api/v1/admin/analytics/overview");
    return res;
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
    patchCacheByPrefix<{ items: AdminCommentDTO[]; total?: number }>(
      "/api/v1/admin/comments",
      (prev, key) => {
        if (key.startsWith("/api/v1/admin/comments/entries")) return prev;
        const queryStatus = getCacheQueryStatus(key);
        if (queryStatus && queryStatus !== status) {
          const nextItems = prev.items.filter((item) => item.id !== id);
          const removed = prev.items.length - nextItems.length;
          return {
            items: nextItems,
            ...(prev.total !== undefined && removed > 0
              ? { total: Math.max(0, prev.total - removed) }
              : prev.total !== undefined
                ? { total: prev.total }
                : {}),
          };
        }
        return {
          ...(prev.total !== undefined ? { total: prev.total } : {}),
          items: prev.items.map((item) => (item.id === id ? { ...item, status } : item)),
        };
      },
    );
    invalidateCache("/api/v1/admin/comments/entries");
    invalidateCache("/api/v1/admin/analytics/overview");
    return res;
  },

  async deleteComment(id: number): Promise<{ ok: boolean }> {
    const res = await apiRequest<{ ok: boolean }>(`/api/v1/admin/comments/${id}`, {
      method: "DELETE",
    });
    patchCacheByPrefix<{ items: AdminCommentDTO[]; total?: number }>(
      "/api/v1/admin/comments",
      (prev, key) => {
        if (key.startsWith("/api/v1/admin/comments/entries")) return prev;
        const nextItems = prev.items
          .filter((item) => item.id !== id)
          .map((item) => (item.parentId === id ? { ...item, parentId: null } : item));
        const removed = prev.items.length - nextItems.length;
        return {
          items: nextItems,
          ...(prev.total !== undefined
            ? { total: Math.max(0, prev.total - (removed > 0 ? removed : 1)) }
            : {}),
        };
      },
    );
    invalidateCache("/api/v1/admin/comments/entries");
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
      patchCacheByPrefix<{ items: AdminCommentDTO[]; total?: number }>(
        "/api/v1/admin/comments",
        (prev, key) => {
          if (key.startsWith("/api/v1/admin/comments/entries")) return prev;
          const nextItems = prev.items
            .filter((item) => !affected.has(item.id))
            .map((item) =>
              item.parentId !== null && affected.has(item.parentId)
                ? { ...item, parentId: null }
                : item,
            );
          return {
            items: nextItems,
            ...(prev.total !== undefined
              ? { total: Math.max(0, prev.total - (res.affectedCount || affected.size)) }
              : {}),
          };
        },
      );
    } else {
      const nextStatus: CommentStatus = input.action === "approve" ? "approved" : "rejected";
      patchCacheByPrefix<{ items: AdminCommentDTO[]; total?: number }>(
        "/api/v1/admin/comments",
        (prev, key) => {
          if (key.startsWith("/api/v1/admin/comments/entries")) return prev;
          const queryStatus = getCacheQueryStatus(key);
          if (queryStatus && queryStatus !== nextStatus) {
            const nextItems = prev.items.filter((item) => !affected.has(item.id));
            const removed = prev.items.length - nextItems.length;
            return {
              items: nextItems,
              ...(prev.total !== undefined ? { total: Math.max(0, prev.total - removed) } : {}),
            };
          }
          return {
            ...(prev.total !== undefined ? { total: prev.total } : {}),
            items: prev.items.map((item) =>
              affected.has(item.id) ? { ...item, status: nextStatus } : item,
            ),
          };
        },
      );
      invalidateCache(`/api/v1/admin/comments?status=${nextStatus}`);
    }
    invalidateCache("/api/v1/admin/comments/entries");
    invalidateCache("/api/v1/admin/analytics/overview");
    return res;
  },
};
