<script setup lang="ts">
import {
  AdminBatchBar,
  AdminBatchControls,
  AdminListState,
  AdminPagination,
} from "@openrin/admin-ui";
import type { CommentStatus } from "@openrin/blog-core/contracts";
import {
  RinBadge,
  RinButton,
  RinCard,
  RinColumn,
  RinRow,
  RinSegmented,
  RinSelect,
} from "@openrin/ui";
import { ArrowLeft, Check, ExternalLink, Trash2, X } from "lucide-vue-next";
import CommentEditDialog from "./CommentEditDialog.vue";
import CommentEntrySummariesList from "./CommentEntrySummariesList.vue";
import CommentItemCard from "./CommentItemCard.vue";
import { ADMIN_COMMENTS_PAGE_SIZE, useCommentsPage } from "./use-comments-page.ts";

const {
  t,
  siteTimeZone,
  filter,
  page,
  total,
  selectedEntryId,
  viewMode,
  items,
  loading,
  hasLoaded,
  entrySummaries,
  entriesLoading,
  entriesHasLoaded,
  activeEntrySummary,
  activeEntryTitle,
  entrySelectOptions,
  batch,
  canBatchApprove,
  canBatchReject,
  editingComment,
  editContent,
  savingEdit,
  statusLabel,
  goToPage,
  selectFilter,
  switchViewMode,
  openEntryComments,
  onEntryDropdownChange,
  backFromEntryFilter,
  openEntryEditor,
  moderate,
  runBatch,
  confirmBatchReject,
  confirmBatchDelete,
  closeEditDialog,
  saveEdit,
  getCommentMenuItems,
} = useCommentsPage();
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

    <CommentEntrySummariesList
      v-if="viewMode === 'entries' && selectedEntryId === null"
      :loading="entriesLoading"
      :has-loaded="entriesHasLoaded"
      :entries="entrySummaries"
      :timezone="siteTimeZone"
      @open-entry-comments="openEntryComments"
      @open-entry-editor="openEntryEditor"
    />

    <AdminListState
      v-else
      :loading="loading"
      :has-loaded="hasLoaded"
      :empty="items.length === 0"
      :loading-text="t('common.loading')"
      :empty-title="t('adminComments.empty')"
    >
      <CommentItemCard
        v-for="c in items"
        :key="c.id"
        :comment="c"
        :timezone="siteTimeZone"
        :selected-entry-id="selectedEntryId"
        :selecting="batch.selecting.value"
        :selected="batch.isSelected(c.id)"
        :busy="batch.busy.value"
        :status-label="statusLabel"
        :menu-items="getCommentMenuItems(c)"
        @item-click="batch.handleItemClick(c.id, $event)"
        @toggle-select="(checked, ev) => batch.toggleItem(c.id, checked, ev)"
        @approve="moderate(c.id, 'approved')"
      />
    </AdminListState>

    <AdminPagination
      v-if="!(viewMode === 'entries' && selectedEntryId === null)"
      :page="page"
      :page-size="ADMIN_COMMENTS_PAGE_SIZE"
      :total="total"
      :loading="loading"
      @change="void goToPage($event)"
    />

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

    <CommentEditDialog
      v-model:content="editContent"
      :open="Boolean(editingComment)"
      :saving="savingEdit"
      @close="closeEditDialog"
      @save="saveEdit"
    />
  </RinColumn>
</template>
