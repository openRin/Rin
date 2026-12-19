import { toastApiError, type useAdminI18n, type useBatchSelection } from "@openrin/admin-runtime";
import { useAdminBatchDelete } from "@openrin/blog-admin";
import type { FriendBatchAction, FriendDTO, FriendStatus } from "@openrin/blog-core/contracts";
import { confirmDialog, type RinDropdownMenuItem, toast } from "@openrin/ui";
import {
  ArrowDownToLine,
  ArrowUpToLine,
  Download,
  ExternalLink,
  ListOrdered,
  Pencil,
  Trash2,
  X,
} from "lucide-vue-next";
import type { Ref } from "vue";
import { friendsApi } from "./api.ts";
import { recompressAvatarsInBrowser } from "./avatar-compress-browser.ts";
import { extractHostedAvatarPrefixes, isExternalAvatarUrl } from "./avatar-url.ts";

export { extractHostedAvatarPrefixes, isExternalAvatarUrl };

export function useFriendsActions(opts: {
  t: ReturnType<typeof useAdminI18n>["t"];
  items: Ref<FriendDTO[]>;
  batch: ReturnType<typeof useBatchSelection<FriendDTO>>;
  localizingAvatars: Ref<boolean>;
  compressingAvatars: Ref<boolean>;
  compressProgress: Ref<{ done: number; total: number } | null>;
  hostedAvatarPrefixes: Ref<string[]>;
  reordering: Ref<boolean>;
  openEditDialog: (f: FriendDTO) => void;
  openMoveDialog: (f: FriendDTO) => void;
  moveFriendToIndex: (f: FriendDTO, toIndex: number) => Promise<boolean>;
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
    compressingAvatars,
    compressProgress,
    hostedAvatarPrefixes,
    reordering,
    openEditDialog,
    openMoveDialog,
    moveFriendToIndex,
    setStatus,
    optimisticRemove,
  } = opts;

  const { runBatchMutation } = useAdminBatchDelete<
    FriendDTO,
    { affectedIds: number[]; affectedCount: number }
  >();

  async function runBatchFriends(action: FriendBatchAction) {
    await runBatchMutation({
      items,
      batch,
      execute: (ids) => friendsApi.batchFriends({ ids, action }),
      applyResult: (_res, affected) => {
        if (action === "delete") {
          items.value = items.value.filter((item) => !affected.has(item.id));
        } else {
          const nextStatus: FriendStatus = action === "approve" ? "approved" : "rejected";
          items.value = items.value.map((item) =>
            affected.has(item.id) ? { ...item, status: nextStatus } : item,
          );
        }
      },
      successMessage: (res) =>
        t(
          action === "delete"
            ? "adminFriends.batchDeleted"
            : action === "approve"
              ? "adminFriends.batchApproved"
              : "adminFriends.batchRejected",
          { count: res.affectedCount },
        ),
      errorMessage: () => t("common.error"),
    });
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

  async function recompressAvatars(ids?: number[]) {
    if (compressingAvatars.value) return;
    compressingAvatars.value = true;
    compressProgress.value = null;
    const formatKb = (bytes: number) => (bytes / 1024).toFixed(bytes >= 10240 ? 0 : 1);
    try {
      const res = await friendsApi.recompressFriendAvatars(ids?.length ? { ids } : {});
      if (res.mode === "queue") {
        toast.info(t("adminFriends.compressQueued", { count: res.queuedCount ?? 0 }));
        return;
      }

      let compressedCount = 0;
      let skippedCount = 0;
      let failedCount = 0;
      let savedBytes = 0;
      let updatedUrls = new Map<number, string>();

      if (res.mode === "browser") {
        const targets = res.targets ?? [];
        if (targets.length === 0) {
          toast.info(t("adminFriends.compressNoneNeeded"));
          return;
        }
        compressProgress.value = { done: 0, total: targets.length };
        const browserRes = await recompressAvatarsInBrowser(targets, (done, total) => {
          compressProgress.value = { done, total };
        });
        compressedCount = browserRes.compressedCount;
        skippedCount = browserRes.skippedCount;
        failedCount = browserRes.failedCount;
        savedBytes = browserRes.savedBytes;
        updatedUrls = browserRes.updatedUrls;
      } else {
        compressedCount = res.compressedCount ?? 0;
        skippedCount = res.skippedCount ?? 0;
        failedCount = res.failedCount ?? 0;
        savedBytes = res.savedBytes ?? 0;
        updatedUrls = new Map(
          (res.items ?? [])
            .filter((item) => item.status === "compressed" && item.avatarUrl)
            .map((item) => [item.id, item.avatarUrl!]),
        );
      }

      if (updatedUrls.size > 0) {
        items.value = items.value.map((item) =>
          updatedUrls.has(item.id) ? { ...item, avatarUrl: updatedUrls.get(item.id)! } : item,
        );
      }

      if (compressedCount === 0 && failedCount === 0) {
        toast.info(t("adminFriends.compressNoneNeeded"));
      } else if (compressedCount > 0) {
        const parts = [
          t("adminFriends.compressSummary", { count: compressedCount, kb: formatKb(savedBytes) }),
        ];
        if (skippedCount > 0) {
          parts.push(t("adminFriends.compressSkipped", { count: skippedCount }));
        }
        if (failedCount > 0) {
          parts.push(t("adminFriends.compressFailed", { count: failedCount }));
        }
        toast.success(parts.join("，"));
      } else {
        toast.error(t("adminFriends.compressFailed", { count: failedCount }));
      }
    } catch (err) {
      toastApiError(err, t("common.error"));
    } finally {
      compressingAvatars.value = false;
      compressProgress.value = null;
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
    const total = items.value.length;
    const globalIndex = total > 1 ? items.value.findIndex((item) => item.id === f.id) : -1;
    const hasMoveItems = total > 1 && globalIndex !== -1;
    if (hasMoveItems) {
      let isFirstMoveItem = true;
      if (globalIndex > 0) {
        menu.push({
          id: "move-top",
          label: t("adminFriends.moveToTop"),
          icon: ArrowUpToLine,
          disabled: reordering.value,
          separatorBefore: isFirstMoveItem,
          onSelect: () => void moveFriendToIndex(f, 0),
        });
        isFirstMoveItem = false;
      }
      if (globalIndex < total - 1) {
        menu.push({
          id: "move-bottom",
          label: t("adminFriends.moveToBottom"),
          icon: ArrowDownToLine,
          disabled: reordering.value,
          separatorBefore: isFirstMoveItem,
          onSelect: () => void moveFriendToIndex(f, total - 1),
        });
        isFirstMoveItem = false;
      }
      menu.push({
        id: "move-position",
        label: t("adminFriends.moveToPosition"),
        icon: ListOrdered,
        disabled: reordering.value,
        separatorBefore: isFirstMoveItem,
        onSelect: () => openMoveDialog(f),
      });
    }
    let needsDangerSeparator = hasMoveItems;
    if (f.status !== "rejected") {
      menu.push({
        id: "reject",
        label: t("adminFriends.reject"),
        icon: X,
        tone: "danger",
        separatorBefore: needsDangerSeparator,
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
      needsDangerSeparator = false;
    }
    menu.push({
      id: "delete",
      label: t("common.delete"),
      icon: Trash2,
      tone: "danger",
      separatorBefore: needsDangerSeparator,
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

  return {
    runBatchFriends,
    confirmBatchAction,
    localizeAvatars,
    recompressAvatars,
    getFriendMenuItems,
  };
}
