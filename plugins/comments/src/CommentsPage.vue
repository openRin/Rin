<script setup lang="ts">
import {
  AdminBatchBar,
  AdminBatchControls,
  AdminListState,
  formatIsoDateTime,
  toastApiError,
  useAdminI18n,
  useBatchSelection,
  useCachedList,
} from "@openrin/admin-sdk";
import type {
  AdminCommentDTO,
  AdminCommentEntrySummaryDTO,
  CommentBatchAction,
  CommentStatus,
} from "@openrin/contracts";
import {
  confirmDialog,
  RinBadge,
  RinButton,
  RinCard,
  RinCheckbox,
  RinColumn,
  RinDialog,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinRow,
  RinSegmented,
  RinSelect,
  toast,
} from "@openrin/ui";
import { ArrowLeft, Check, ExternalLink, FileText, Pencil, Trash2, X } from "lucide-vue-next";
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { commentsApi } from "./api.ts";

const { t } = useAdminI18n();
const route = useRoute();
const router = useRouter();
const filter = ref<"" | CommentStatus>("");

const selectedEntryId = computed<number | null>(() => {
  const raw = route.query.entryId;
  const parsed = typeof raw === "string" ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : null;
});

const viewMode = computed<"all" | "entries">(() => {
  if (selectedEntryId.value !== null) return "all";
  return route.query.view === "entries" ? "entries" : "all";
});

const {
  items,
  loading,
  hasLoaded,
  hydrateFromPeek,
  load: fetchComments,
  optimisticRemove,
} = useCachedList<AdminCommentDTO>({
  peek: () =>
    commentsApi.peekAdminComments({
      status: filter.value || undefined,
      entryId: selectedEntryId.value ?? undefined,
    })?.items,
  fetch: async () =>
    (
      await commentsApi.listAdminComments({
        status: filter.value || undefined,
        entryId: selectedEntryId.value ?? undefined,
      })
    ).items,
  errorMessage: () => t("adminComments.loadFailed"),
});

const entrySummaries = ref<AdminCommentEntrySummaryDTO[]>(
  commentsApi.peekAdminCommentEntries()?.items ?? [],
);
const entriesLoading = ref(false);
const entriesHasLoaded = ref(entrySummaries.value.length > 0);

const activeEntrySummary = computed(() =>
  selectedEntryId.value === null
    ? null
    : (entrySummaries.value.find((e) => e.entryId === selectedEntryId.value) ?? null),
);

const activeEntryTitle = computed(() => {
  if (activeEntrySummary.value) return activeEntrySummary.value.entryTitle;
  const first = items.value.find((item) => item.entryId === selectedEntryId.value);
  return first?.entryTitle ?? (selectedEntryId.value ? `#${selectedEntryId.value}` : "");
});

const entrySelectOptions = computed(() => [
  { value: "", label: t("adminComments.allEntries") },
  ...entrySummaries.value.map((e) => ({
    value: String(e.entryId),
    label: `${e.entryTitle} (${e.totalCount})`,
  })),
]);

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

async function loadEntrySummaries(force = false) {
  const peeked = commentsApi.peekAdminCommentEntries();
  if (peeked && !force) {
    entrySummaries.value = peeked.items;
    entriesHasLoaded.value = true;
  } else if (!entriesHasLoaded.value) {
    entriesLoading.value = true;
  }
  try {
    const res = await commentsApi.listAdminCommentEntries(force);
    entrySummaries.value = res.items;
    entriesHasLoaded.value = true;
  } catch (err) {
    toastApiError(err, t("adminComments.loadFailed"));
  } finally {
    entriesLoading.value = false;
  }
}

function selectFilter(tab: "" | CommentStatus) {
  filter.value = tab;
  batch.clearSelection();
  void load();
}

function switchViewMode(mode: "all" | "entries") {
  batch.clearSelection();
  if (mode === "entries") {
    void router.push({ path: "/comments", query: { view: "entries" } });
  } else {
    void router.push({ path: "/comments" });
  }
}

function openEntryComments(entryId: number) {
  batch.clearSelection();
  void router.push({ path: "/comments", query: { entryId: String(entryId) } });
}

function onEntryDropdownChange(value: string) {
  batch.clearSelection();
  if (!value) {
    void router.push({ path: "/comments" });
  } else {
    void router.push({ path: "/comments", query: { entryId: value } });
  }
}

function backFromEntryFilter() {
  batch.clearSelection();
  void router.push({ path: "/comments", query: { view: "entries" } });
}

function openEntryEditor(entryId: number) {
  void router.push(`/entries/${entryId}`);
}

watch(
  [selectedEntryId, viewMode],
  ([entryId, mode]) => {
    batch.clearSelection();
    if (mode === "entries") {
      void loadEntrySummaries();
    } else {
      void load();
      if (entryId !== null) {
        void loadEntrySummaries();
      }
    }
  },
  { flush: "post" },
);

onMounted(() => {
  if (viewMode.value === "entries") {
    void loadEntrySummaries();
  } else {
    void load();
    if (selectedEntryId.value !== null) {
      void loadEntrySummaries();
    }
  }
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
    await commentsApi.moderateComment(id, status);
    if (selectedEntryId.value !== null) {
      void loadEntrySummaries(true);
    }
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
    },
    onRollback: () => {
      for (const child of items.value) {
        if (detachedChildIds.includes(child.id)) {
          child.parentId = id;
        }
      }
    },
  });
  if (ok) {
    batch.removeFromSelection(id);
    if (selectedEntryId.value !== null) {
      void loadEntrySummaries(true);
    }
  }
}

async function runBatch(action: CommentBatchAction) {
  const ids = batch.selectedItems.value.map((item) => item.id);
  if (ids.length === 0 || batch.busy.value) return;
  batch.busy.value = true;
  try {
    const res = await commentsApi.batchComments({ ids, action });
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
    if (selectedEntryId.value !== null) {
      void loadEntrySummaries(true);
    }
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

const editingComment = ref<AdminCommentDTO | null>(null);
const editContent = ref("");
const savingEdit = ref(false);

function openEditDialog(comment: AdminCommentDTO) {
  editingComment.value = comment;
  editContent.value = comment.content;
}

function closeEditDialog() {
  if (savingEdit.value) return;
  editingComment.value = null;
}

async function saveEdit() {
  const target = editingComment.value;
  const trimmed = editContent.value.trim();
  if (!target || !trimmed || savingEdit.value) return;
  savingEdit.value = true;
  try {
    await commentsApi.updateComment(target.id, { content: trimmed });
    const idx = items.value.findIndex((item) => item.id === target.id);
    if (idx !== -1 && items.value[idx]) {
      items.value[idx] = { ...items.value[idx]!, content: trimmed };
    }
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
    {
      id: "edit",
      label: t("common.edit"),
      icon: Pencil,
      onSelect: () => {
        openEditDialog(c);
      },
    },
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
</script>

<template>
  <RinColumn :gap="4" :class="{ 'admin-has-batch-bar': batch.hasSelection.value }">
    <template v-if="selectedEntryId === null">
      <RinRow :gap="3" align="center" justify="between" wrap>
        <RinRow :gap="2" align="center" wrap>
          <RinSegmented
            :model-value="viewMode"
            :options="[
              { value: 'all', label: t('adminComments.viewAll') },
              { value: 'entries', label: t('adminComments.viewByEntry') },
            ]"
            @update:model-value="switchViewMode($event as 'all' | 'entries')"
          />
          <RinSegmented
            v-if="viewMode === 'all'"
            :model-value="filter"
            :options="
              (['', 'pending', 'approved', 'rejected'] as const).map((tab) => ({
                value: tab,
                label: tab ? statusLabel(tab) : t('common.all'),
              }))
            "
            @update:model-value="selectFilter($event as '' | CommentStatus)"
          />
        </RinRow>

        <AdminBatchControls
          v-if="viewMode === 'all'"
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
    </template>

    <template v-else>
      <RinCard variant="bordered" padding="md">
        <RinRow :gap="3" align="center" justify="between" wrap>
          <RinRow :gap="2" align="center" wrap style="min-width: 0; flex: 1 1 auto;">
            <RinButton variant="ghost" size="sm" @click="backFromEntryFilter">
              <ArrowLeft :size="14" />
              <span>{{ t("adminComments.backToEntries") }}</span>
            </RinButton>
            <h2 class="rin-text" data-size="sm" data-weight="semibold" data-truncate="true" style="margin: 0;">
              {{ activeEntryTitle }}
            </h2>
            <RinBadge v-if="activeEntrySummary" tone="muted">
              {{ t("adminComments.commentsCount", { count: activeEntrySummary.totalCount }) }}
            </RinBadge>
            <RinBadge v-if="activeEntrySummary && activeEntrySummary.pendingCount > 0" tone="warning">
              {{ t("adminComments.pendingCount", { count: activeEntrySummary.pendingCount }) }}
            </RinBadge>
          </RinRow>

          <RinRow :gap="2" align="center" wrap>
            <div v-if="entrySummaries.length > 1" style="min-width: 200px; max-width: 260px;">
              <RinSelect
                :model-value="String(selectedEntryId)"
                size="sm"
                :options="entrySelectOptions"
                :placeholder="t('adminComments.filterByEntry')"
                @update:model-value="onEntryDropdownChange"
              />
            </div>
            <RinButton variant="secondary" size="sm" @click="openEntryEditor(selectedEntryId)">
              <ExternalLink :size="14" />
              <span>{{ t("adminComments.editEntry") }}</span>
            </RinButton>
          </RinRow>
        </RinRow>
      </RinCard>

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
    </template>

    <AdminListState
      v-if="viewMode === 'entries' && selectedEntryId === null"
      :loading="entriesLoading"
      :has-loaded="entriesHasLoaded"
      :empty="entrySummaries.length === 0"
      :loading-text="t('common.loading')"
      :empty-title="t('adminComments.noCommentedEntries')"
    >
      <RinCard
        v-for="entry in entrySummaries"
        :key="entry.entryId"
        variant="elevated"
        padding="md"
        class="admin-comment-entry-card"
        @click="openEntryComments(entry.entryId)"
      >
        <RinRow :gap="3" align="center" justify="between" wrap>
          <RinColumn :gap="1" style="min-width: 0; flex: 1 1 0%;">
            <RinRow :gap="2" align="center" wrap>
              <span class="rin-text" data-size="sm" data-weight="semibold" data-truncate="true">
                {{ entry.entryTitle }}
              </span>
              <RinBadge tone="muted">
                {{ t("adminComments.commentsCount", { count: entry.totalCount }) }}
              </RinBadge>
              <RinBadge v-if="entry.pendingCount > 0" tone="warning">
                {{ t("adminComments.pendingCount", { count: entry.pendingCount }) }}
              </RinBadge>
            </RinRow>
            <span class="rin-text" data-size="xs" data-tone="muted">
              {{ t("adminComments.latestCommentAt", { time: formatIsoDateTime(entry.latestCommentAt) }) }}
            </span>
          </RinColumn>

          <RinRow :gap="2" align="center" style="flex-shrink: 0;">
            <RinButton
              variant="ghost"
              size="sm"
              :title="t('adminComments.editEntry')"
              :aria-label="t('adminComments.editEntry')"
              @click.stop="openEntryEditor(entry.entryId)"
            >
              <ExternalLink :size="14" />
            </RinButton>
            <RinButton variant="secondary" size="sm" @click.stop="openEntryComments(entry.entryId)">
              {{ t("adminComments.viewEntryComments") }}
            </RinButton>
          </RinRow>
        </RinRow>
      </RinCard>
    </AdminListState>

    <AdminListState
      v-else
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
                <button
                  v-if="selectedEntryId === null"
                  type="button"
                  class="admin-comment-entry-link"
                  :title="t('adminComments.viewEntryComments')"
                  @click.stop="openEntryComments(c.entryId)"
                >
                  <FileText :size="12" />
                  <span>{{ t("adminComments.onEntry", { title: c.entryTitle }) }}</span>
                </button>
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

    <RinDialog
      :open="Boolean(editingComment)"
      :title="t('adminComments.editTitle')"
      size="md"
      @close="closeEditDialog"
    >
      <RinColumn :gap="3">
        <label class="rin-text" data-size="xs" data-weight="medium">
          {{ t("adminComments.contentLabel") }}
        </label>
        <textarea
          v-model="editContent"
          rows="5"
          class="admin-comment-edit-textarea"
          :placeholder="t('adminComments.contentPlaceholder')"
        />
        <RinRow :gap="2" justify="end">
          <RinButton variant="ghost" size="sm" :disabled="savingEdit" @click="closeEditDialog">
            {{ t("common.cancel") }}
          </RinButton>
          <RinButton
            variant="primary"
            size="sm"
            :disabled="savingEdit || !editContent.trim()"
            @click="void saveEdit()"
          >
            {{ savingEdit ? t("common.saving") : t("common.save") }}
          </RinButton>
        </RinRow>
      </RinColumn>
    </RinDialog>
  </RinColumn>
</template>

<style scoped lang="less">
.admin-comment-entry-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--rin-text-muted);
  font: inherit;
  font-size: inherit;
  cursor: pointer;
  transition: color 0.15s ease;

  &:hover {
    color: var(--rin-accent);
    text-decoration: underline;
    text-underline-offset: 2px;
  }
}

.admin-comment-entry-card {
  cursor: pointer;
  transition: border-color 0.15s ease;

  &:hover {
    border-color: var(--rin-border-strong, var(--rin-accent));
  }
}

.admin-comment-edit-textarea {
  width: 100%;
  padding: 0.65rem 0.75rem;
  border-radius: var(--rin-radius-md);
  border: 1px solid var(--rin-border);
  background: var(--rin-surface);
  color: var(--rin-text);
  font-family: inherit;
  font-size: 0.875rem;
  line-height: 1.5;
  resize: vertical;

  &:focus {
    outline: none;
    border-color: var(--rin-accent);
  }
}
</style>
