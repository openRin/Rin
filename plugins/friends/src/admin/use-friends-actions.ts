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
import { collectUpdatedAvatarUrls, friendsApi } from "./api.ts";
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

  type FriendsTKey = Parameters<typeof t>[0];
  const confirmDanger = (
    titleKey: FriendsTKey,
    descKey: FriendsTKey,
    confirmKey: FriendsTKey,
    params: Record<string, string | number>,
  ) =>
    confirmDialog({
      title: t(titleKey),
      description: t(descKey, params),
      confirmLabel: t(confirmKey),
      cancelLabel: t("common.cancel"),
      tone: "danger",
    });

  function applyAvatarUpdates(updatedUrls: Map<number, string>) {
    if (updatedUrls.size === 0) return;
    items.value = items.value.map((item) =>
      updatedUrls.has(item.id) ? { ...item, avatarUrl: updatedUrls.get(item.id)! } : item,
    );
  }

  function toastAvatarSummary(opts: {
    doneCount: number;
    skippedCount: number;
    failedCount: number;
    noneText: string;
    summaryText: string;
    skippedKey: FriendsTKey;
    failedKey: FriendsTKey;
  }) {
    if (opts.doneCount === 0 && opts.failedCount === 0) {
      toast.info(opts.noneText);
    } else if (opts.doneCount > 0) {
      const parts = [opts.summaryText];
      if (opts.skippedCount > 0) parts.push(t(opts.skippedKey, { count: opts.skippedCount }));
      if (opts.failedCount > 0) parts.push(t(opts.failedKey, { count: opts.failedCount }));
      toast.success(parts.join("，"));
    } else {
      toast.error(t(opts.failedKey, { count: opts.failedCount }));
    }
  }

  async function confirmBatchAction(action: "reject" | "delete") {
    const isReject = action === "reject";
    const ok = await confirmDanger(
      isReject ? "adminConfirm.batchRejectFriendsTitle" : "adminConfirm.batchDeleteFriendsTitle",
      isReject ? "adminConfirm.batchRejectFriendsDesc" : "adminConfirm.batchDeleteFriendsDesc",
      isReject ? "adminFriends.batchReject" : "adminFriends.batchDelete",
      { count: batch.selectedCount.value },
    );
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
      applyAvatarUpdates(collectUpdatedAvatarUrls(res.results, "localized"));
      if (clearBatchSelection) batch.clearSelection();
      toastAvatarSummary({
        doneCount: res.localizedCount,
        skippedCount: res.skippedCount,
        failedCount: res.failedCount,
        noneText: t("adminFriends.localizeNoneNeeded"),
        summaryText: t("adminFriends.localizeSummary", { localized: res.localizedCount }),
        skippedKey: "adminFriends.localizeSkipped",
        failedKey: "adminFriends.localizeFailed",
      });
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

      let outcome: {
        compressedCount: number;
        skippedCount: number;
        failedCount: number;
        savedBytes: number;
        updatedUrls: Map<number, string>;
      };
      if (res.mode === "browser") {
        const targets = res.targets ?? [];
        if (targets.length === 0) {
          toast.info(t("adminFriends.compressNoneNeeded"));
          return;
        }
        compressProgress.value = { done: 0, total: targets.length };
        const { recompressAvatarsInBrowser } = await import("./avatar-compress-browser.ts");
        outcome = await recompressAvatarsInBrowser(targets, (done, total) => {
          compressProgress.value = { done, total };
        });
      } else {
        outcome = {
          compressedCount: res.compressedCount ?? 0,
          skippedCount: res.skippedCount ?? 0,
          failedCount: res.failedCount ?? 0,
          savedBytes: res.savedBytes ?? 0,
          updatedUrls: collectUpdatedAvatarUrls(res.items ?? [], "compressed"),
        };
      }

      applyAvatarUpdates(outcome.updatedUrls);
      toastAvatarSummary({
        doneCount: outcome.compressedCount,
        skippedCount: outcome.skippedCount,
        failedCount: outcome.failedCount,
        noneText: t("adminFriends.compressNoneNeeded"),
        summaryText: t("adminFriends.compressSummary", {
          count: outcome.compressedCount,
          kb: formatKb(outcome.savedBytes),
        }),
        skippedKey: "adminFriends.compressSkipped",
        failedKey: "adminFriends.compressFailed",
      });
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
          const ok = await confirmDanger(
            "adminConfirm.rejectFriendTitle",
            "adminConfirm.rejectFriendDesc",
            "adminFriends.reject",
            { name: f.name },
          );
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
        const ok = await confirmDanger(
          "adminConfirm.deleteFriendTitle",
          "adminConfirm.deleteFriendDesc",
          "common.delete",
          { name: f.name },
        );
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
