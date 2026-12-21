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

interface AdminCommentEntriesParams {
  limit?: number;
  offset?: number;
}

type AdminCommentsListCache = { items: AdminCommentDTO[]; total?: number; pendingCount?: number };
type AdminCommentEntriesCache = { items: AdminCommentEntrySummaryDTO[]; total?: number };

const LIST_PREFIX = "/api/v1/admin/comments";
const ENTRIES_PATH = "/api/v1/admin/comments/entries";

function buildAdminCommentEntriesPath(params?: AdminCommentEntriesParams): string {
  const qs = new URLSearchParams();
  if (params?.limit !== undefined) qs.set("limit", String(params.limit));
  if (params?.offset !== undefined) qs.set("offset", String(params.offset));
  const str = qs.toString();
  return str ? `${ENTRIES_PATH}?${str}` : ENTRIES_PATH;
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
  return str ? `${LIST_PREFIX}?${str}` : LIST_PREFIX;
}

function getCacheQueryStatus(key: string): string {
  const qIdx = key.indexOf("?");
  return qIdx === -1 ? "" : (new URLSearchParams(key.slice(qIdx + 1)).get("status") ?? "");
}

function patchCommentListCache(
  updater: (prev: AdminCommentsListCache, key: string) => AdminCommentsListCache,
): void {
  patchCacheByPrefix<AdminCommentsListCache>(LIST_PREFIX, (prev, key) =>
    key.startsWith(ENTRIES_PATH) ? prev : updater(prev, key),
  );
}

function invalidateSummaryAndOverview(): void {
  invalidateCache(ENTRIES_PATH);
  invalidateCache("/api/v1/admin/analytics/overview");
}

function adjustPendingCount(
  prev: AdminCommentsListCache,
  delta: number | undefined,
): { pendingCount?: number } {
  if (prev.pendingCount === undefined) return {};
  if (delta === undefined) return {};
  return { pendingCount: Math.max(0, prev.pendingCount + delta) };
}

function applyStatusToListCache(affected: ReadonlySet<number>, status: CommentStatus): void {
  patchCommentListCache((prev, key) => {
    const queryStatus = getCacheQueryStatus(key);
    let pendingDelta = 0;
    let sawAllAffected = true;
    let matchedCount = 0;
    for (const item of prev.items) {
      if (!affected.has(item.id)) continue;
      matchedCount += 1;
      if (item.status === "pending" && status !== "pending") pendingDelta -= 1;
      else if (item.status !== "pending" && status === "pending") pendingDelta += 1;
    }
    if (matchedCount < affected.size) sawAllAffected = false;
    const nextPending = adjustPendingCount(prev, sawAllAffected ? pendingDelta : undefined);
    if (queryStatus && queryStatus !== status) {
      const items = prev.items.filter((item) => !affected.has(item.id));
      const removed = prev.items.length - items.length;
      return {
        items,
        ...(prev.total !== undefined ? { total: Math.max(0, prev.total - removed) } : {}),
        ...nextPending,
      };
    }
    return {
      ...(prev.total !== undefined ? { total: prev.total } : {}),
      ...nextPending,
      items: prev.items.map((item) => (affected.has(item.id) ? { ...item, status } : item)),
    };
  });
}

function applyDeleteToListCache(affected: ReadonlySet<number>, fallbackRemoved: number): void {
  patchCommentListCache((prev) => {
    let pendingDelta = 0;
    let matchedCount = 0;
    for (const item of prev.items) {
      if (!affected.has(item.id)) continue;
      matchedCount += 1;
      if (item.status === "pending") pendingDelta -= 1;
    }
    const items = prev.items
      .filter((item) => !affected.has(item.id))
      .map((item) =>
        item.parentId !== null && affected.has(item.parentId) ? { ...item, parentId: null } : item,
      );
    const removed = fallbackRemoved || prev.items.length - items.length;
    const nextPending = adjustPendingCount(
      prev,
      matchedCount === affected.size ? pendingDelta : undefined,
    );
    return {
      items,
      ...(prev.total !== undefined ? { total: Math.max(0, prev.total - removed) } : {}),
      ...nextPending,
    };
  });
}

export const commentsApi = {
  peekAdminComments(params?: AdminCommentsListParams): AdminCommentsListCache | undefined {
    return peekCache<AdminCommentsListCache>(buildAdminCommentsPath(params));
  },

  listAdminComments(
    params?: AdminCommentsListParams,
    force = false,
  ): Promise<AdminCommentsListCache> {
    return cachedGet(buildAdminCommentsPath(params), force);
  },

  peekAdminCommentEntries(
    params?: AdminCommentEntriesParams,
  ): AdminCommentEntriesCache | undefined {
    return peekCache<AdminCommentEntriesCache>(buildAdminCommentEntriesPath(params));
  },

  listAdminCommentEntries(
    params?: AdminCommentEntriesParams,
    force = false,
  ): Promise<AdminCommentEntriesCache> {
    return cachedGet(buildAdminCommentEntriesPath(params), force);
  },

  async updateComment(
    id: number,
    patch: ModerateCommentInput,
  ): Promise<{ ok: boolean; status: CommentStatus; content: string }> {
    const res = await apiRequest<{ ok: boolean; status: CommentStatus; content: string }>(
      `${LIST_PREFIX}/${id}`,
      { method: "PATCH", body: JSON.stringify(patch) },
    );
    patchCommentListCache((prev) => ({
      ...(prev.total !== undefined ? { total: prev.total } : {}),
      ...(prev.pendingCount !== undefined ? { pendingCount: prev.pendingCount } : {}),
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
    }));
    invalidateSummaryAndOverview();
    return res;
  },

  async moderateComment(
    id: number,
    status: CommentStatus,
  ): Promise<{ ok: boolean; status: CommentStatus }> {
    const res = await apiRequest<{ ok: boolean; status: CommentStatus }>(`${LIST_PREFIX}/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    });
    applyStatusToListCache(new Set([id]), status);
    invalidateSummaryAndOverview();
    return res;
  },

  async deleteComment(id: number): Promise<{ ok: boolean }> {
    const res = await apiRequest<{ ok: boolean }>(`${LIST_PREFIX}/${id}`, { method: "DELETE" });
    applyDeleteToListCache(new Set([id]), 0);
    invalidateSummaryAndOverview();
    return res;
  },

  async batchComments(input: BatchCommentsInput): Promise<BatchCommentsResponse> {
    const res = await apiRequest<BatchCommentsResponse>(`${LIST_PREFIX}/batch`, {
      method: "POST",
      body: JSON.stringify(input),
    });
    const affected = new Set(res.affectedIds.length > 0 ? res.affectedIds : input.ids);
    if (input.action === "delete") {
      applyDeleteToListCache(affected, res.affectedCount || affected.size);
    } else {
      const nextStatus: CommentStatus = input.action === "approve" ? "approved" : "rejected";
      applyStatusToListCache(affected, nextStatus);
      invalidateCache(`${LIST_PREFIX}?status=${nextStatus}`);
    }
    invalidateSummaryAndOverview();
    return res;
  },
};
