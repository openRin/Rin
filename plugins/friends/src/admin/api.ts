import { cachedGet, mutateJson, patchCache, peekCache } from "@openrin/admin-runtime";
import type {
  AdminFriendInput,
  BatchFriendsInput,
  BatchFriendsResponse,
  FriendDTO,
  LocalizeFriendAvatarsResponse,
  ReorderFriendInput,
  ReorderFriendResponse,
  UpdateFriendInput,
} from "@openrin/blog-core/contracts";
import type {
  RecompressFriendAvatarsInput,
  RecompressFriendAvatarsResponse,
} from "../lib/avatar-compress-contracts.ts";

export const friendsApi = {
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
      items: [...prev.items, res.friend],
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

  patchFriendsOrderCache(items: FriendDTO[]): void {
    patchCache<{ items: FriendDTO[] }>("/api/v1/admin/friends", () => ({ items }));
  },

  reorderFriend(input: ReorderFriendInput): Promise<ReorderFriendResponse> {
    return mutateJson<ReorderFriendResponse>("POST", "/api/v1/admin/friends/reorder", input, []);
  },

  async localizeFriendAvatars(ids: number[]): Promise<LocalizeFriendAvatarsResponse> {
    const res = await mutateJson<LocalizeFriendAvatarsResponse>(
      "POST",
      "/api/v1/admin/friends/localize-avatars",
      { ids },
      ["/api/v1/admin/media", "/api/v1/admin/analytics/overview"],
    );
    if (res.mode !== "queue" && Array.isArray(res.results)) {
      const updatedUrls = new Map(
        res.results
          .filter((item) => item.status === "localized" && item.avatarUrl)
          .map((item) => [item.id, item.avatarUrl!]),
      );
      if (updatedUrls.size > 0) {
        patchCache<{ items: FriendDTO[] }>("/api/v1/admin/friends", (prev) => ({
          items: prev.items.map((item) =>
            updatedUrls.has(item.id) ? { ...item, avatarUrl: updatedUrls.get(item.id)! } : item,
          ),
        }));
      }
    }
    return res;
  },

  async recompressFriendAvatars(
    input: RecompressFriendAvatarsInput = {},
  ): Promise<RecompressFriendAvatarsResponse> {
    const res = await mutateJson<RecompressFriendAvatarsResponse>(
      "POST",
      "/api/v1/admin/friends/recompress-avatars",
      input,
      ["/api/v1/admin/media", "/api/v1/admin/analytics/overview"],
    );
    if (res.mode === "sync" && Array.isArray(res.items)) {
      const updatedUrls = new Map(
        res.items
          .filter((item) => item.status === "compressed" && item.avatarUrl)
          .map((item) => [item.id, item.avatarUrl!]),
      );
      if (updatedUrls.size > 0) {
        patchCache<{ items: FriendDTO[] }>("/api/v1/admin/friends", (prev) => ({
          items: prev.items.map((item) =>
            updatedUrls.has(item.id) ? { ...item, avatarUrl: updatedUrls.get(item.id)! } : item,
          ),
        }));
      }
    }
    return res;
  },
};
