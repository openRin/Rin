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
  RinSegmented,
  toast,
} from "@openrin/ui";
import { Check, Trash2, X } from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import AdminBatchBar from "../components/AdminBatchBar.vue";
import AdminBatchControls from "../components/AdminBatchControls.vue";
import AdminListState from "../components/AdminListState.vue";
import { useBatchSelection } from "../composables/useBatchSelection.ts";
import { useCachedList } from "../composables/useCachedList.ts";
import { apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { formatIsoDateTime, toastApiError } from "../lib/ui-utils.ts";

const { t } = useAdminI18n();
const filter = ref<"" | CommentStatus>("");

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

const batch = useBatchSelection(items);
const canBatchApprove = computed(() =>
  batch.selectedItems.value.some((item) => item.status !== "approved"),
);
const canBatchReject = computed(() =>
  batch.selectedItems.value.some((item) => item.status !== "rejected"),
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

async function load() {
  hydrateFromPeek();
  await fetchComments();
  batch.pruneSelection();
}

function selectFilter(tab: "" | CommentStatus) {
  filter.value = tab;
  batch.clearSelection();
  void load();
}

onMounted(() => {
  void load();
});

async function moderate(id: number, status: CommentStatus) {
  const idx = items.value.findIndex((item) => item.id === id);
  if (idx === -1) return;
  const prev = items.value[idx];
  if (!prev) return;
  if (filter.value && filter.value !== status) {
    items.value.splice(idx, 1);
    batch.removeFromSelection(id);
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
      batch.removeFromSelection(id);
    },
    onRollback: () => {
      for (const child of items.value) {
        if (detachedChildIds.includes(child.id)) {
          child.parentId = id;
        }
      }
    },
  });
  if (ok) batch.removeFromSelection(id);
}

async function runBatch(action: CommentBatchAction) {
  const ids = batch.selectedItems.value.map((item) => item.id);
  if (ids.length === 0 || batch.busy.value) return;
  batch.busy.value = true;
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
    batch.clearSelection();
  } catch (err) {
    toastApiError(err, t("common.error"));
  } finally {
    batch.busy.value = false;
  }
}

async function confirmBatchReject() {
  const ok = await confirmDialog({
    title: t("adminConfirm.batchRejectCommentsTitle"),
    description: t("adminConfirm.batchRejectCommentsDesc", { count: batch.selectedCount.value }),
    confirmLabel: t("adminComments.batchReject"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (ok) await runBatch("reject");
}

async function confirmBatchDelete() {
  const ok = await confirmDialog({
    title: t("adminConfirm.batchDeleteCommentsTitle"),
    description: t("adminConfirm.batchDeleteCommentsDesc", { count: batch.selectedCount.value }),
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
  <RinColumn :gap="4" :class="{ 'admin-has-batch-bar': batch.hasSelection.value }">
    <RinRow :gap="3" align="center" justify="between" wrap>
      <RinSegmented
        :model-value="filter"
        :options="
          (['', 'pending', 'approved', 'rejected'] as const).map((tab) => ({
            value: tab,
            label: tab ? statusLabel(tab) : t('common.all'),
          }))
        "
        @update:model-value="selectFilter($event as '' | CommentStatus)"
      />

      <AdminBatchControls
        :selecting="batch.selecting.value"
        :total="items.length"
        :selected-count="batch.selectedCount.value"
        :all-selected="batch.allSelected.value"
        :some-selected="batch.someSelected.value"
        :disabled="batch.busy.value"
        @enter="batch.enterSelection"
        @exit="batch.exitSelection"
        @toggle-all="batch.toggleAll"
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
        class="admin-selectable-item"
        :data-selecting="batch.selecting.value ? 'true' : 'false'"
        :data-selected="batch.isSelected(c.id) ? 'true' : 'false'"
        @click="batch.handleItemClick(c.id, $event)"
      >
        <RinRow :gap="3" align="start" justify="between" wrap>
          <RinRow :gap="3" align="start" style="flex: 1 1 0%; min-width: 0;">
            <RinCheckbox
              v-if="batch.selecting.value"
              class="admin-select-checkbox"
              :model-value="batch.isSelected(c.id)"
              :disabled="batch.busy.value"
              :aria-label="t('adminComments.selectComment', { author: c.authorName })"
              @select="(checked, ev) => batch.toggleItem(c.id, checked, ev)"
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
              :disabled="batch.busy.value"
              @click="moderate(c.id, 'approved')"
            >
              <Check :size="14" />
              <span>{{ t("adminComments.approve") }}</span>
            </RinButton>
            <RinDropdownMenu
              :items="getCommentMenuItems(c)"
              :disabled="batch.busy.value"
              :aria-label="t('common.moreActions')"
            />
          </RinRow>
        </RinRow>
      </RinCard>
    </AdminListState>

    <AdminBatchBar
      :open="batch.hasSelection.value"
      :selected-count="batch.selectedCount.value"
      :label="t('adminComments.selectedCount', { count: batch.selectedCount.value })"
      :busy="batch.busy.value"
      @clear="batch.clearSelection"
    >
      <template #actions>
        <RinButton
          v-if="canBatchApprove"
          type="button"
          variant="secondary"
          size="sm"
          :disabled="batch.busy.value"
          @click="void runBatch('approve')"
        >
          <Check :size="14" />
          <span>{{ t("adminComments.batchApprove") }}</span>
        </RinButton>
        <RinButton
          v-if="canBatchReject"
          type="button"
          variant="secondary"
          size="sm"
          :disabled="batch.busy.value"
          @click="void confirmBatchReject()"
        >
          <X :size="14" />
          <span>{{ t("adminComments.batchReject") }}</span>
        </RinButton>
        <RinButton
          type="button"
          variant="danger"
          size="sm"
          :disabled="batch.busy.value"
          @click="void confirmBatchDelete()"
        >
          <Trash2 :size="14" />
          <span>{{ t("adminComments.batchDelete") }}</span>
        </RinButton>
      </template>
    </AdminBatchBar>
  </RinColumn>
</template>
