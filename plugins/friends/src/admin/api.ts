import {
  cachedGet,
  invalidateCache,
  mutateJson,
  patchCache,
  peekCache,
} from "@openrin/admin-runtime";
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

const FRIENDS_CACHE_KEY = "/api/v1/admin/friends";
const INVALIDATE_FRIEND_WRITE = ["/api/v1/admin/analytics/overview", "/api/v1/admin/media"];

export function collectUpdatedAvatarUrls(
  items: ReadonlyArray<{ id: number; status: string; avatarUrl?: string }>,
  matchStatus: string,
): Map<number, string> {
  return new Map(
    items
      .filter((item) => item.status === matchStatus && item.avatarUrl)
      .map((item) => [item.id, item.avatarUrl!]),
  );
}

function patchFriendsCache(
  updater: (prev: { items: FriendDTO[] }) => { items: FriendDTO[] },
): void {
  patchCache<{ items: FriendDTO[] }>(FRIENDS_CACHE_KEY, updater);
}

function patchFriendAvatarsCache(updatedUrls: Map<number, string>): void {
  if (updatedUrls.size === 0) return;
  patchFriendsCache((prev) => ({
    items: prev.items.map((item) =>
      updatedUrls.has(item.id) ? { ...item, avatarUrl: updatedUrls.get(item.id)! } : item,
    ),
  }));
}

export const friendsApi = {
  peekAdminFriends(): { items: FriendDTO[] } | undefined {
    return peekCache<{ items: FriendDTO[] }>(FRIENDS_CACHE_KEY);
  },

  listAdminFriends(force = false): Promise<{ items: FriendDTO[] }> {
    return cachedGet(FRIENDS_CACHE_KEY, force);
  },

  async createFriend(input: AdminFriendInput): Promise<{ friend: FriendDTO }> {
    const res = await mutateJson<{ friend: FriendDTO }>(
      "POST",
      FRIENDS_CACHE_KEY,
      input,
      INVALIDATE_FRIEND_WRITE,
    );
    patchFriendsCache((prev) => ({ items: [...prev.items, res.friend] }));
    return res;
  },

  async updateFriend(id: number, input: UpdateFriendInput): Promise<{ friend: FriendDTO }> {
    const res = await mutateJson<{ friend: FriendDTO }>(
      "PATCH",
      `${FRIENDS_CACHE_KEY}/${id}`,
      input,
      INVALIDATE_FRIEND_WRITE,
    );
    patchFriendsCache((prev) => ({
      items: prev.items.map((item) => (item.id === id ? res.friend : item)),
    }));
    return res;
  },

  async deleteFriend(id: number): Promise<{ ok: boolean }> {
    const res = await mutateJson<{ ok: boolean }>(
      "DELETE",
      `${FRIENDS_CACHE_KEY}/${id}`,
      undefined,
      INVALIDATE_FRIEND_WRITE,
    );
    patchFriendsCache((prev) => ({
      items: prev.items.filter((item) => item.id !== id),
    }));
    return res;
  },

  async batchFriends(input: BatchFriendsInput): Promise<BatchFriendsResponse> {
    const res = await mutateJson<BatchFriendsResponse>(
      "POST",
      `${FRIENDS_CACHE_KEY}/batch`,
      input,
      INVALIDATE_FRIEND_WRITE,
    );
    const affected = new Set(res.affectedIds.length > 0 ? res.affectedIds : input.ids);
    patchFriendsCache((prev) => {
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

  async checkFriendsHealth(): Promise<{
    checked: number;
    results: Array<{ id: number; healthStatus: string }>;
  }> {
    const allResults: Array<{ id: number; healthStatus: string }> = [];
    let afterId = 0;
    try {
      for (let batch = 0; batch < 100; batch += 1) {
        const res = await mutateJson<{
          checked: number;
          results: Array<{ id: number; healthStatus: string }>;
          hasMore?: boolean;
          nextAfterId?: number | null;
        }>("POST", `${FRIENDS_CACHE_KEY}/check-health`, { afterId }, []);
        allResults.push(...res.results);
        if (!res.hasMore || typeof res.nextAfterId !== "number" || res.nextAfterId <= afterId) {
          break;
        }
        afterId = res.nextAfterId;
      }
    } finally {
      if (allResults.length > 0) {
        invalidateCache(FRIENDS_CACHE_KEY);
      }
    }
    return { checked: allResults.length, results: allResults };
  },

  patchFriendsOrderCache(items: FriendDTO[]): void {
    patchFriendsCache(() => ({ items }));
  },

  reorderFriend(input: ReorderFriendInput): Promise<ReorderFriendResponse> {
    return mutateJson<ReorderFriendResponse>("POST", `${FRIENDS_CACHE_KEY}/reorder`, input, []);
  },

  async localizeFriendAvatars(ids: number[]): Promise<LocalizeFriendAvatarsResponse> {
    const res = await mutateJson<LocalizeFriendAvatarsResponse>(
      "POST",
      `${FRIENDS_CACHE_KEY}/localize-avatars`,
      { ids },
      INVALIDATE_FRIEND_WRITE,
    );
    if (res.mode !== "queue" && Array.isArray(res.results)) {
      patchFriendAvatarsCache(collectUpdatedAvatarUrls(res.results, "localized"));
    }
    return res;
  },

  async recompressFriendAvatars(
    input: RecompressFriendAvatarsInput = {},
  ): Promise<RecompressFriendAvatarsResponse> {
    const res = await mutateJson<RecompressFriendAvatarsResponse>(
      "POST",
      `${FRIENDS_CACHE_KEY}/recompress-avatars`,
      input,
      INVALIDATE_FRIEND_WRITE,
    );
    if (res.mode === "sync" && Array.isArray(res.items)) {
      patchFriendAvatarsCache(collectUpdatedAvatarUrls(res.items, "compressed"));
    }
    return res;
  },
};
