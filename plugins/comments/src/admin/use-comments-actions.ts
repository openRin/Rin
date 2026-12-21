import { toastApiError } from "@openrin/admin-runtime";
import { useAdminBatchDelete } from "@openrin/blog-admin";
import type {
  AdminCommentDTO,
  CommentBatchAction,
  CommentStatus,
} from "@openrin/blog-core/contracts";
import type { TranslateFn } from "@openrin/i18n";
import { confirmDialog, type RinDropdownMenuItem, toast } from "@openrin/ui";
import { Pencil, Trash2, X } from "lucide-vue-next";
import { type Ref, ref } from "vue";
import { commentsApi } from "./api.ts";

export function useCommentsActions(params: {
  t: TranslateFn;
  items: Ref<AdminCommentDTO[]>;
  filter: Ref<"" | CommentStatus>;
  selectedEntryId: Ref<number | null>;
  batch: {
    selectedItems: Ref<AdminCommentDTO[]>;
    selectedCount: Ref<number>;
    busy: Ref<boolean>;
    removeFromSelection: (id: number) => void;
    clearSelection: () => void;
  };
  optimisticRemove: (
    id: number,
    fn: () => Promise<unknown>,
    opts: { fallbackError: string; onOptimistic?: () => void; onRollback?: () => void },
  ) => Promise<boolean>;
  loadEntrySummaries: (force?: boolean) => Promise<void>;
  onAfterListShrink?: (removedCount: number) => Promise<void> | void;
  onPendingCountDelta?: (delta: number) => void;
}) {
  const {
    t,
    items,
    filter,
    selectedEntryId,
    batch,
    optimisticRemove,
    loadEntrySummaries,
    onAfterListShrink,
    onPendingCountDelta,
  } = params;

  async function moderate(id: number, status: CommentStatus) {
    const idx = items.value.findIndex((item) => item.id === id);
    if (idx === -1) return;
    const prev = items.value[idx];
    if (!prev) return;
    const pendingDelta =
      prev.status === "pending" && status !== "pending"
        ? -1
        : prev.status !== "pending" && status === "pending"
          ? 1
          : 0;
    const removedFromView = Boolean(filter.value && filter.value !== status);
    if (removedFromView) {
      items.value.splice(idx, 1);
      batch.removeFromSelection(id);
    } else {
      items.value[idx] = { ...prev, status };
    }
    if (pendingDelta !== 0) onPendingCountDelta?.(pendingDelta);
    try {
      await commentsApi.moderateComment(id, status);
      if (selectedEntryId.value !== null) void loadEntrySummaries(true);
      if (removedFromView) await onAfterListShrink?.(1);
    } catch (err) {
      const currentIdx = items.value.findIndex((item) => item.id === id);
      if (currentIdx !== -1) items.value[currentIdx] = prev;
      else if (!filter.value || filter.value === prev.status) {
        items.value.splice(Math.min(idx, items.value.length), 0, prev);
      }
      if (pendingDelta !== 0) onPendingCountDelta?.(-pendingDelta);
      toastApiError(err, t("common.error"));
    }
  }

  async function remove(id: number) {
    const target = items.value.find((item) => item.id === id);
    const wasPending = target?.status === "pending";
    let detachedChildIds: number[] = [];
    const ok = await optimisticRemove(id, () => commentsApi.deleteComment(id), {
      fallbackError: t("common.error"),
      onOptimistic: () => {
        detachedChildIds = [];
        for (const child of items.value) {
          if (child.parentId === id) {
            detachedChildIds.push(child.id);
            child.parentId = null;
          }
        }
        batch.removeFromSelection(id);
        if (wasPending) onPendingCountDelta?.(-1);
      },
      onRollback: () => {
        for (const child of items.value) {
          if (detachedChildIds.includes(child.id)) child.parentId = id;
        }
        if (wasPending) onPendingCountDelta?.(1);
      },
    });
    if (ok) {
      batch.removeFromSelection(id);
      if (selectedEntryId.value !== null) void loadEntrySummaries(true);
      await onAfterListShrink?.(1);
    }
  }

  const { runBatchMutation } = useAdminBatchDelete<
    AdminCommentDTO,
    { affectedIds: number[]; affectedCount: number }
  >();

  async function runBatch(action: CommentBatchAction) {
    let shrunkBy = 0;
    await runBatchMutation({
      items,
      batch,
      execute: (ids) => commentsApi.batchComments({ ids, action }),
      applyResult: (res, affected) => {
        const pendingAffected = items.value.reduce(
          (sum, item) => sum + (affected.has(item.id) && item.status === "pending" ? 1 : 0),
          0,
        );
        if (pendingAffected > 0) onPendingCountDelta?.(-pendingAffected);
        if (action === "delete") {
          items.value = items.value
            .filter((item) => !affected.has(item.id))
            .map((item) =>
              item.parentId !== null && affected.has(item.parentId)
                ? { ...item, parentId: null }
                : item,
            );
          shrunkBy = res.affectedCount || affected.size;
        } else {
          const nextStatus: CommentStatus = action === "approve" ? "approved" : "rejected";
          if (filter.value && filter.value !== nextStatus) {
            const prevLen = items.value.length;
            items.value = items.value.filter((item) => !affected.has(item.id));
            shrunkBy = prevLen - items.value.length;
          } else {
            items.value = items.value.map((item) =>
              affected.has(item.id) ? { ...item, status: nextStatus } : item,
            );
          }
        }
      },
      successMessage: (res) =>
        t(
          action === "delete"
            ? "adminComments.batchDeleted"
            : action === "approve"
              ? "adminComments.batchApproved"
              : "adminComments.batchRejected",
          { count: res.affectedCount },
        ),
      onAfterSuccess: async () => {
        if (selectedEntryId.value !== null) void loadEntrySummaries(true);
        if (shrunkBy > 0) await onAfterListShrink?.(shrunkBy);
      },
      errorMessage: () => t("common.error"),
    });
  }

  const confirmDanger = async (
    title: string,
    description: string,
    confirmLabel: string,
    action: () => Promise<void>,
  ) => {
    if (
      await confirmDialog({
        title,
        description,
        confirmLabel,
        cancelLabel: t("common.cancel"),
        tone: "danger",
      })
    ) {
      await action();
    }
  };

  const confirmBatchReject = () =>
    confirmDanger(
      t("adminConfirm.batchRejectCommentsTitle"),
      t("adminConfirm.batchRejectCommentsDesc", { count: batch.selectedCount.value }),
      t("adminComments.batchReject"),
      () => runBatch("reject"),
    );

  const confirmBatchDelete = () =>
    confirmDanger(
      t("adminConfirm.batchDeleteCommentsTitle"),
      t("adminConfirm.batchDeleteCommentsDesc", { count: batch.selectedCount.value }),
      t("adminComments.batchDelete"),
      () => runBatch("delete"),
    );

  const confirmReject = (c: AdminCommentDTO) =>
    confirmDanger(
      t("adminConfirm.rejectCommentTitle"),
      t("adminConfirm.rejectCommentDesc", { author: c.authorName }),
      t("adminComments.reject"),
      () => moderate(c.id, "rejected"),
    );

  const confirmRemove = (c: AdminCommentDTO) =>
    confirmDanger(
      t("adminConfirm.deleteCommentTitle"),
      t("adminConfirm.deleteCommentDesc", { author: c.authorName }),
      t("common.delete"),
      () => remove(c.id),
    );

  const editingComment = ref<AdminCommentDTO | null>(null);
  const editContent = ref("");
  const savingEdit = ref(false);

  function openEditDialog(comment: AdminCommentDTO) {
    editingComment.value = comment;
    editContent.value = comment.content;
  }

  function closeEditDialog() {
    if (!savingEdit.value) editingComment.value = null;
  }

  async function saveEdit() {
    const target = editingComment.value;
    const trimmed = editContent.value.trim();
    if (!target || !trimmed || savingEdit.value) return;
    savingEdit.value = true;
    try {
      await commentsApi.updateComment(target.id, { content: trimmed });
      const idx = items.value.findIndex((item) => item.id === target.id);
      if (idx !== -1 && items.value[idx])
        items.value[idx] = { ...items.value[idx]!, content: trimmed };
      toast.success(t("adminComments.updated"));
      editingComment.value = null;
    } catch (err) {
      toastApiError(err, t("common.error"));
    } finally {
      savingEdit.value = false;
    }
  }

  function getCommentMenuItems(c: AdminCommentDTO): RinDropdownMenuItem[] {
    const menu: RinDropdownMenuItem[] = [
      { id: "edit", label: t("common.edit"), icon: Pencil, onSelect: () => openEditDialog(c) },
    ];
    if (c.status !== "rejected") {
      menu.push({
        id: "reject",
        label: t("adminComments.reject"),
        icon: X,
        tone: "danger",
        onSelect: () => {
          void confirmReject(c);
        },
      });
    }
    menu.push({
      id: "delete",
      label: t("common.delete"),
      icon: Trash2,
      tone: "danger",
      onSelect: () => {
        void confirmRemove(c);
      },
    });
    return menu;
  }

  return {
    editingComment,
    editContent,
    savingEdit,
    moderate,
    runBatch,
    confirmBatchReject,
    confirmBatchDelete,
    closeEditDialog,
    saveEdit,
    getCommentMenuItems,
  };
}
