import { toastApiError, type useAdminI18n } from "@openrin/admin-runtime";
import type { FriendDTO } from "@openrin/blog-core/contracts";
import { type Ref, ref } from "vue";
import { friendsApi } from "./api.ts";

export function useFriendsReorder(opts: {
  t: ReturnType<typeof useAdminI18n>["t"];
  items: Ref<FriendDTO[]>;
  selecting: Ref<boolean>;
}) {
  const { t, items, selecting } = opts;
  const reordering = ref(false);
  const draggingId = ref<number | null>(null);
  const dragOverId = ref<number | null>(null);

  async function moveFriend(fromIndex: number, toIndex: number) {
    if (
      reordering.value ||
      fromIndex === toIndex ||
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= items.value.length ||
      toIndex >= items.value.length
    ) {
      return;
    }

    const prev = [...items.value];
    const next = [...prev];
    const [moved] = next.splice(fromIndex, 1);
    if (!moved) return;
    next.splice(toIndex, 0, moved);

    const beforeId = toIndex > 0 ? (next[toIndex - 1]?.id ?? null) : null;
    const afterId = toIndex < next.length - 1 ? (next[toIndex + 1]?.id ?? null) : null;

    reordering.value = true;
    items.value = next;
    friendsApi.patchFriendsOrderCache(next);

    try {
      const res = await friendsApi.reorderFriend({ id: moved.id, beforeId, afterId });
      const updated = items.value.map((item) =>
        item.id === moved.id ? { ...item, rankKey: res.rankKey } : item,
      );
      items.value = updated;
      friendsApi.patchFriendsOrderCache(updated);
    } catch (err) {
      items.value = prev;
      friendsApi.patchFriendsOrderCache(prev);
      toastApiError(err, t("adminFriends.reorderFailed"));
    } finally {
      reordering.value = false;
    }
  }

  function moveFriendByDelta(index: number, delta: -1 | 1) {
    void moveFriend(index, index + delta);
  }

  function onDragStart(id: number, event: DragEvent) {
    if (selecting.value || reordering.value || items.value.length <= 1) {
      event.preventDefault();
      return;
    }
    draggingId.value = id;
    dragOverId.value = null;
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", String(id));
    }
  }

  function onDragOver(targetId: number, event: DragEvent) {
    if (draggingId.value === null || selecting.value || reordering.value) return;
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = "move";
    }
    if (draggingId.value !== targetId) {
      dragOverId.value = targetId;
    }
  }

  function onDragLeave(targetId: number) {
    if (dragOverId.value === targetId) {
      dragOverId.value = null;
    }
  }

  function onDrop(targetId: number, event: DragEvent) {
    event.preventDefault();
    const sourceId = draggingId.value;
    draggingId.value = null;
    dragOverId.value = null;
    if (sourceId === null || sourceId === targetId) return;
    const fromIndex = items.value.findIndex((item) => item.id === sourceId);
    const toIndex = items.value.findIndex((item) => item.id === targetId);
    if (fromIndex !== -1 && toIndex !== -1) {
      void moveFriend(fromIndex, toIndex);
    }
  }

  function onDragEnd() {
    draggingId.value = null;
    dragOverId.value = null;
  }

  return {
    reordering,
    draggingId,
    dragOverId,
    moveFriendByDelta,
    onDragStart,
    onDragOver,
    onDragLeave,
    onDrop,
    onDragEnd,
  };
}
