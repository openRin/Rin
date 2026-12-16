<script setup lang="ts">
import type { AdminCommentDTO, CommentBatchAction, CommentStatus } from "@openrin/contracts";
import {
  confirmDialog,
  RinBadge,
  RinButton,
  RinCard,
  RinCheckbox,
  RinColumn,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinRow,
  toast,
} from "@openrin/ui";
import { Check, Trash2, X } from "lucide-vue-next";
import { computed, onMounted, onUnmounted, ref } from "vue";
import AdminListState from "../components/AdminListState.vue";
import CommentsBatchBar from "../components/CommentsBatchBar.vue";
import { useCachedList } from "../composables/useCachedList.ts";
import { apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { formatIsoDateTime, toastApiError } from "../lib/ui-utils.ts";

const { t } = useAdminI18n();
const filter = ref<"" | CommentStatus>("");
const selectedIds = ref<Set<number>>(new Set());
const lastToggledId = ref<number | null>(null);
const batchBusy = ref(false);

const {
  items,
  loading,
  hasLoaded,
  hydrateFromPeek,
  load: fetchComments,
  optimisticRemove,
} = useCachedList<AdminCommentDTO>({
  peek: () => apiClient.peekAdminComments(filter.value || undefined)?.items,
  fetch: async () => (await apiClient.listAdminComments(filter.value || undefined)).items,
  errorMessage: () => t("adminComments.loadFailed"),
});

const selectedItems = computed(() => items.value.filter((item) => selectedIds.value.has(item.id)));
const selectedCount = computed(() => selectedItems.value.length);
const allSelected = computed(
  () => items.value.length > 0 && selectedCount.value === items.value.length,
);
const someSelected = computed(
  () => selectedCount.value > 0 && selectedCount.value < items.value.length,
);
const canBatchApprove = computed(() =>
  selectedItems.value.some((item) => item.status !== "approved"),
);
const canBatchReject = computed(() =>
  selectedItems.value.some((item) => item.status !== "rejected"),
);

function statusLabel(status: CommentStatus): string {
  switch (status) {
    case "approved":
      return t("adminComments.approved");
    case "rejected":
      return t("adminComments.rejected");
    default:
      return t("adminComments.pending");
  }
}

function clearSelection() {
  selectedIds.value = new Set();
  lastToggledId.value = null;
}

function pruneSelection() {
  if (selectedIds.value.size === 0) return;
  const visible = new Set(items.value.map((item) => item.id));
  const next = new Set<number>();
  for (const id of selectedIds.value) {
    if (visible.has(id)) next.add(id);
  }
  selectedIds.value = next;
  if (lastToggledId.value !== null && !visible.has(lastToggledId.value)) {
    lastToggledId.value = null;
  }
}

async function load() {
  hydrateFromPeek();
  await fetchComments();
  pruneSelection();
}

function selectFilter(tab: "" | CommentStatus) {
  filter.value = tab;
  clearSelection();
  void load();
}

function handleToggleSelect(id: number, checked: boolean, event: MouseEvent) {
  const next = new Set(selectedIds.value);
  if (event.shiftKey && lastToggledId.value !== null && lastToggledId.value !== id) {
    const startIdx = items.value.findIndex((item) => item.id === lastToggledId.value);
    const endIdx = items.value.findIndex((item) => item.id === id);
    if (startIdx !== -1 && endIdx !== -1) {
      const [lo, hi] = startIdx < endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
      for (let i = lo; i <= hi; i++) {
        const row = items.value[i];
        if (!row) continue;
        if (checked) next.add(row.id);
        else next.delete(row.id);
      }
      selectedIds.value = next;
      lastToggledId.value = id;
      return;
    }
  }
  if (checked) next.add(id);
  else next.delete(id);
  selectedIds.value = next;
  lastToggledId.value = id;
}

function toggleSelectAll() {
  if (allSelected.value) {
    clearSelection();
  } else {
    selectedIds.value = new Set(items.value.map((item) => item.id));
    lastToggledId.value = null;
  }
}

function removeFromSelection(id: number) {
  if (!selectedIds.value.has(id)) return;
  const next = new Set(selectedIds.value);
  next.delete(id);
  selectedIds.value = next;
  if (lastToggledId.value === id) lastToggledId.value = null;
}

function onKeyDown(event: KeyboardEvent) {
  if (event.key !== "Escape" || selectedCount.value === 0 || batchBusy.value) return;
  if (document.querySelector('[role="dialog"]')) return;
  clearSelection();
}

onMounted(() => {
  void load();
  window.addEventListener("keydown", onKeyDown);
});
onUnmounted(() => {
  window.removeEventListener("keydown", onKeyDown);
});

async function moderate(id: number, status: CommentStatus) {
  const idx = items.value.findIndex((item) => item.id === id);
  if (idx === -1) return;
  const prev = items.value[idx];
  if (!prev) return;
  if (filter.value && filter.value !== status) {
    items.value.splice(idx, 1);
    removeFromSelection(id);
  } else {
    items.value[idx] = { ...prev, status };
  }

  try {
    await apiClient.moderateComment(id, status);
  } catch (err) {
    const currentIdx = items.value.findIndex((item) => item.id === id);
    if (currentIdx !== -1) {
      items.value[currentIdx] = prev;
    } else if (!filter.value || filter.value === prev.status) {
      items.value.splice(Math.min(idx, items.value.length), 0, prev);
    }
    toastApiError(err, t("common.error"));
  }
}

async function remove(id: number) {
  let detachedChildIds: number[] = [];
  const ok = await optimisticRemove(id, () => apiClient.deleteComment(id), {
    fallbackError: t("common.error"),
    onOptimistic: () => {
      detachedChildIds = [];
      for (const child of items.value) {
        if (child.parentId === id) {
          detachedChildIds.push(child.id);
          child.parentId = null;
        }
      }
      removeFromSelection(id);
    },
    onRollback: () => {
      for (const child of items.value) {
        if (detachedChildIds.includes(child.id)) {
          child.parentId = id;
        }
      }
    },
  });
  if (ok) removeFromSelection(id);
}

async function runBatch(action: CommentBatchAction) {
  const ids = selectedItems.value.map((item) => item.id);
  if (ids.length === 0 || batchBusy.value) return;
  batchBusy.value = true;
  try {
    const res = await apiClient.batchComments({ ids, action });
    const affected = new Set(res.affectedIds.length > 0 ? res.affectedIds : ids);
    if (action === "delete") {
      items.value = items.value
        .filter((item) => !affected.has(item.id))
        .map((item) =>
          item.parentId !== null && affected.has(item.parentId)
            ? { ...item, parentId: null }
            : item,
        );
      toast.success(t("adminComments.batchDeleted", { count: res.affectedCount }));
    } else {
      const nextStatus: CommentStatus = action === "approve" ? "approved" : "rejected";
      if (filter.value && filter.value !== nextStatus) {
        items.value = items.value.filter((item) => !affected.has(item.id));
      } else {
        items.value = items.value.map((item) =>
          affected.has(item.id) ? { ...item, status: nextStatus } : item,
        );
      }
      toast.success(
        t(action === "approve" ? "adminComments.batchApproved" : "adminComments.batchRejected", {
          count: res.affectedCount,
        }),
      );
    }
    clearSelection();
  } catch (err) {
    toastApiError(err, t("common.error"));
  } finally {
    batchBusy.value = false;
  }
}

async function confirmBatchReject() {
  const ok = await confirmDialog({
    title: t("adminConfirm.batchRejectCommentsTitle"),
    description: t("adminConfirm.batchRejectCommentsDesc", { count: selectedCount.value }),
    confirmLabel: t("adminComments.batchReject"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (ok) await runBatch("reject");
}

async function confirmBatchDelete() {
  const ok = await confirmDialog({
    title: t("adminConfirm.batchDeleteCommentsTitle"),
    description: t("adminConfirm.batchDeleteCommentsDesc", { count: selectedCount.value }),
    confirmLabel: t("adminComments.batchDelete"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (ok) await runBatch("delete");
}

async function confirmReject(c: AdminCommentDTO) {
  const ok = await confirmDialog({
    title: t("adminConfirm.rejectCommentTitle"),
    description: t("adminConfirm.rejectCommentDesc", { author: c.authorName }),
    confirmLabel: t("adminComments.reject"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (ok) await moderate(c.id, "rejected");
}

async function confirmRemove(c: AdminCommentDTO) {
  const ok = await confirmDialog({
    title: t("adminConfirm.deleteCommentTitle"),
    description: t("adminConfirm.deleteCommentDesc", { author: c.authorName }),
    confirmLabel: t("common.delete"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (ok) await remove(c.id);
}

function getCommentMenuItems(c: AdminCommentDTO): RinDropdownMenuItem[] {
  const menu: RinDropdownMenuItem[] = [];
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
</script>

<template>
  <RinColumn :gap="4" :class="{ 'admin-comments-has-selection': selectedCount > 0 }">
    <RinRow :gap="3" align="center" justify="between" wrap>
      <RinRow :gap="2" wrap>
        <RinButton
          v-for="tab in (['', 'pending', 'approved', 'rejected'] as const)"
          :key="tab"
          :variant="filter === tab ? 'primary' : 'secondary'"
          size="sm"
          @click="selectFilter(tab)"
        >
          {{ tab ? statusLabel(tab) : t("common.all") }}
        </RinButton>
      </RinRow>

      <RinCheckbox
        v-if="items.length > 0"
        :model-value="allSelected"
        :indeterminate="someSelected"
        :disabled="batchBusy"
        :label="
          selectedCount > 0
            ? t('adminComments.selectedProgress', { selected: selectedCount, total: items.length })
            : t('adminComments.selectAll', { count: items.length })
        "
        @select="toggleSelectAll"
      />
    </RinRow>

    <AdminListState
      :loading="loading"
      :has-loaded="hasLoaded"
      :empty="items.length === 0"
      :loading-text="t('common.loading')"
      :empty-title="t('adminComments.empty')"
    >
      <RinCard
        v-for="c in items"
        :key="c.id"
        variant="elevated"
        padding="md"
        class="admin-comment-card"
        :data-selected="selectedIds.has(c.id) ? 'true' : 'false'"
      >
        <RinRow :gap="3" align="start" justify="between" wrap>
          <RinRow :gap="3" align="start" style="flex: 1 1 0%; min-width: 0;">
            <RinCheckbox
              class="admin-comment-checkbox"
              :model-value="selectedIds.has(c.id)"
              :disabled="batchBusy"
              :aria-label="t('adminComments.selectComment', { author: c.authorName })"
              @select="(checked, ev) => handleToggleSelect(c.id, checked, ev)"
            />
            <RinColumn :gap="1" style="flex: 1 1 0%; min-width: 0;">
              <RinRow :gap="2" align="center" wrap class="rin-text" data-size="xs">
                <span class="rin-text" data-weight="semibold">{{ c.authorName }}</span>
                <span v-if="c.guestEmail" class="rin-text" data-tone="muted">({{ c.guestEmail }})</span>
                <RinBadge
                  :tone="c.status === 'approved' ? 'success' : c.status === 'pending' ? 'warning' : 'muted'"
                >
                  {{ statusLabel(c.status) }}
                </RinBadge>
                <span class="rin-text" data-tone="muted">{{ t("adminComments.onEntry", { title: c.entryTitle }) }}</span>
              </RinRow>
              <p class="rin-text" data-size="sm" style="white-space: pre-wrap; word-break: break-word;">{{ c.content }}</p>
              <span class="rin-text" data-size="xs" data-tone="muted">
                {{ formatIsoDateTime(c.createdAt) }}
              </span>
            </RinColumn>
          </RinRow>

          <RinRow :gap="1" align="center" style="flex-shrink: 0;">
            <RinButton
              v-if="c.status !== 'approved'"
              size="sm"
              variant="secondary"
              :disabled="batchBusy"
              @click="moderate(c.id, 'approved')"
            >
              <Check :size="14" />
              <span>{{ t("adminComments.approve") }}</span>
            </RinButton>
            <RinDropdownMenu
              :items="getCommentMenuItems(c)"
              :disabled="batchBusy"
              :aria-label="t('common.moreActions')"
            />
          </RinRow>
        </RinRow>
      </RinCard>
    </AdminListState>

    <CommentsBatchBar
      :selected-count="selectedCount"
      :can-approve="canBatchApprove"
      :can-reject="canBatchReject"
      :busy="batchBusy"
      @approve="void runBatch('approve')"
      @reject="void confirmBatchReject()"
      @delete="void confirmBatchDelete()"
      @clear="clearSelection"
    />
  </RinColumn>
</template>
