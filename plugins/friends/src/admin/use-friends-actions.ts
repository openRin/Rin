import { toastApiError, type useAdminI18n, type useBatchSelection } from "@openrin/admin-runtime";
import type { FriendBatchAction, FriendDTO, FriendStatus } from "@openrin/blog-core/contracts";
import { confirmDialog, type RinDropdownMenuItem, toast } from "@openrin/ui";
import { Download, ExternalLink, Pencil, Trash2, X } from "lucide-vue-next";
import type { Ref } from "vue";
import { friendsApi } from "./api.ts";
import { extractHostedAvatarPrefixes, isExternalAvatarUrl } from "./avatar-url.ts";

export { extractHostedAvatarPrefixes, isExternalAvatarUrl };

export function useFriendsActions(opts: {
  t: ReturnType<typeof useAdminI18n>["t"];
  items: Ref<FriendDTO[]>;
  batch: ReturnType<typeof useBatchSelection<FriendDTO>>;
  localizingAvatars: Ref<boolean>;
  hostedAvatarPrefixes: Ref<string[]>;
  openEditDialog: (f: FriendDTO) => void;
  setStatus: (id: number, status: FriendStatus) => Promise<void>;
  optimisticRemove: (
    id: number,
    removeFn: () => Promise<unknown>,
    options: { fallbackError: string },
  ) => Promise<boolean>;
}) {
  const {
    t,
    items,
    batch,
    localizingAvatars,
    hostedAvatarPrefixes,
    openEditDialog,
    setStatus,
    optimisticRemove,
  } = opts;

  async function runBatchFriends(action: FriendBatchAction) {
    const ids = batch.selectedItems.value.map((item) => item.id);
    if (ids.length === 0 || batch.effectiveBusy.value) return;
    batch.busy.value = true;
    try {
      const res = await friendsApi.batchFriends({ ids, action });
      const affected = new Set(res.affectedIds.length > 0 ? res.affectedIds : ids);
      if (action === "delete") {
        items.value = items.value.filter((item) => !affected.has(item.id));
        toast.success(t("adminFriends.batchDeleted", { count: res.affectedCount }));
      } else {
        const nextStatus: FriendStatus = action === "approve" ? "approved" : "rejected";
        items.value = items.value.map((item) =>
          affected.has(item.id) ? { ...item, status: nextStatus } : item,
        );
        toast.success(
          t(action === "approve" ? "adminFriends.batchApproved" : "adminFriends.batchRejected", {
            count: res.affectedCount,
          }),
        );
      }
      batch.clearSelection();
    } catch (err) {
      toastApiError(err, t("common.error"));
    } finally {
      batch.busy.value = false;
    }
  }

  async function confirmBatchAction(action: "reject" | "delete") {
    const ok = await confirmDialog({
      title: t(
        action === "reject"
          ? "adminConfirm.batchRejectFriendsTitle"
          : "adminConfirm.batchDeleteFriendsTitle",
      ),
      description: t(
        action === "reject"
          ? "adminConfirm.batchRejectFriendsDesc"
          : "adminConfirm.batchDeleteFriendsDesc",
        { count: batch.selectedCount.value },
      ),
      confirmLabel: t(
        action === "reject" ? "adminFriends.batchReject" : "adminFriends.batchDelete",
      ),
      cancelLabel: t("common.cancel"),
      tone: "danger",
    });
    if (ok) await runBatchFriends(action);
  }

  async function localizeAvatars(ids: number[], clearBatchSelection: boolean) {
    if (ids.length === 0 || localizingAvatars.value) return;
    localizingAvatars.value = true;
    try {
      const res = await friendsApi.localizeFriendAvatars(ids);
      if (res.mode === "queue") {
        if (clearBatchSelection) batch.clearSelection();
        toast.info(t("adminFriends.localizeQueued", { count: res.queuedCount ?? ids.length }));
        return;
      }
      const updatedUrls = new Map(
        res.results
          .filter((item) => item.status === "localized" && item.avatarUrl)
          .map((item) => [item.id, item.avatarUrl!]),
      );
      if (updatedUrls.size > 0) {
        items.value = items.value.map((item) =>
          updatedUrls.has(item.id) ? { ...item, avatarUrl: updatedUrls.get(item.id)! } : item,
        );
      }
      if (clearBatchSelection) batch.clearSelection();

      if (res.localizedCount === 0 && res.failedCount === 0) {
        toast.info(t("adminFriends.localizeNoneNeeded"));
      } else if (res.localizedCount > 0) {
        const parts = [t("adminFriends.localizeSummary", { localized: res.localizedCount })];
        if (res.skippedCount > 0)
          parts.push(t("adminFriends.localizeSkipped", { count: res.skippedCount }));
        if (res.failedCount > 0)
          parts.push(t("adminFriends.localizeFailed", { count: res.failedCount }));
        toast.success(parts.join("，"));
      } else {
        toast.error(t("adminFriends.localizeFailed", { count: res.failedCount }));
      }
    } catch (err) {
      toastApiError(err, t("common.error"));
    } finally {
      localizingAvatars.value = false;
    }
  }

  function getFriendMenuItems(f: FriendDTO): RinDropdownMenuItem[] {
    const menu: RinDropdownMenuItem[] = [
      {
        id: "edit",
        label: t("adminFriends.editButton"),
        icon: Pencil,
        onSelect: () => openEditDialog(f),
      },
      {
        id: "open",
        label: t("common.openInNewTab"),
        icon: ExternalLink,
        onSelect: () => window.open(f.siteUrl, "_blank", "noopener,noreferrer"),
      },
    ];
    if (isExternalAvatarUrl(f.avatarUrl, hostedAvatarPrefixes.value)) {
      menu.push({
        id: "localize-avatar",
        label: t("adminFriends.localizeAvatarSingle"),
        icon: Download,
        onSelect: () => void localizeAvatars([f.id], false),
      });
    }
    if (f.status !== "rejected") {
      menu.push({
        id: "reject",
        label: t("adminFriends.reject"),
        icon: X,
        tone: "danger",
        onSelect: async () => {
          const ok = await confirmDialog({
            title: t("adminConfirm.rejectFriendTitle"),
            description: t("adminConfirm.rejectFriendDesc", { name: f.name }),
            confirmLabel: t("adminFriends.reject"),
            cancelLabel: t("common.cancel"),
            tone: "danger",
          });
          if (ok) await setStatus(f.id, "rejected");
        },
      });
    }
    menu.push({
      id: "delete",
      label: t("common.delete"),
      icon: Trash2,
      tone: "danger",
      onSelect: async () => {
        const ok = await confirmDialog({
          title: t("adminConfirm.deleteFriendTitle"),
          description: t("adminConfirm.deleteFriendDesc", { name: f.name }),
          confirmLabel: t("common.delete"),
          cancelLabel: t("common.cancel"),
          tone: "danger",
        });
        if (ok) {
          const removed = await optimisticRemove(f.id, () => friendsApi.deleteFriend(f.id), {
            fallbackError: t("common.error"),
          });
          if (removed) batch.removeFromSelection(f.id);
        }
      },
    });
    return menu;
  }

  return { runBatchFriends, confirmBatchAction, localizeAvatars, getFriendMenuItems };
}
