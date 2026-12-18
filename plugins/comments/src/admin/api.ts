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

function buildAdminCommentsPath(params?: { status?: CommentStatus; entryId?: number }): string {
  const qs = new URLSearchParams();
  if (params?.status) qs.set("status", params.status);
  if (params?.entryId !== undefined && params.entryId >= 1) {
    qs.set("entryId", String(params.entryId));
  }
  const str = qs.toString();
  return str ? `/api/v1/admin/comments?${str}` : "/api/v1/admin/comments";
}

function getCacheQueryStatus(key: string): string {
  const qIdx = key.indexOf("?");
  if (qIdx === -1) return "";
  return new URLSearchParams(key.slice(qIdx + 1)).get("status") ?? "";
}

export const commentsApi = {
  peekAdminComments(params?: {
    status?: CommentStatus;
    entryId?: number;
  }): { items: AdminCommentDTO[] } | undefined {
    return peekCache<{ items: AdminCommentDTO[] }>(buildAdminCommentsPath(params));
  },

  listAdminComments(
    params?: { status?: CommentStatus; entryId?: number },
    force = false,
  ): Promise<{ items: AdminCommentDTO[] }> {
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
    patchCacheByPrefix<{ items: AdminCommentDTO[] }>("/api/v1/admin/comments", (prev, key) => {
      if (key.startsWith("/api/v1/admin/comments/entries")) return prev;
      return {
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
    });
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
    patchCacheByPrefix<{ items: AdminCommentDTO[] }>("/api/v1/admin/comments", (prev, key) => {
      if (key.startsWith("/api/v1/admin/comments/entries")) return prev;
      const queryStatus = getCacheQueryStatus(key);
      if (queryStatus && queryStatus !== status) {
        return { items: prev.items.filter((item) => item.id !== id) };
      }
      return {
        items: prev.items.map((item) => (item.id === id ? { ...item, status } : item)),
      };
    });
    invalidateCache("/api/v1/admin/comments/entries");
    invalidateCache("/api/v1/admin/analytics/overview");
    return res;
  },

  async deleteComment(id: number): Promise<{ ok: boolean }> {
    const res = await apiRequest<{ ok: boolean }>(`/api/v1/admin/comments/${id}`, {
      method: "DELETE",
    });
    patchCacheByPrefix<{ items: AdminCommentDTO[] }>("/api/v1/admin/comments", (prev, key) => {
      if (key.startsWith("/api/v1/admin/comments/entries")) return prev;
      return {
        items: prev.items
          .filter((item) => item.id !== id)
          .map((item) => (item.parentId === id ? { ...item, parentId: null } : item)),
      };
    });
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
      patchCacheByPrefix<{ items: AdminCommentDTO[] }>("/api/v1/admin/comments", (prev, key) => {
        if (key.startsWith("/api/v1/admin/comments/entries")) return prev;
        return {
          items: prev.items
            .filter((item) => !affected.has(item.id))
            .map((item) =>
              item.parentId !== null && affected.has(item.parentId)
                ? { ...item, parentId: null }
                : item,
            ),
        };
      });
    } else {
      const nextStatus: CommentStatus = input.action === "approve" ? "approved" : "rejected";
      patchCacheByPrefix<{ items: AdminCommentDTO[] }>("/api/v1/admin/comments", (prev, key) => {
        if (key.startsWith("/api/v1/admin/comments/entries")) return prev;
        const queryStatus = getCacheQueryStatus(key);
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
    invalidateCache("/api/v1/admin/comments/entries");
    invalidateCache("/api/v1/admin/analytics/overview");
    return res;
  },
};
