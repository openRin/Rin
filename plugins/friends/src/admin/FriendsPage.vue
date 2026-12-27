<script setup lang="ts">
import { useTopbarPublicLink } from "@openrin/admin-runtime";
import {
  AdminBatchBar,
  AdminBatchControls,
  AdminListState,
  AdminPagination,
} from "@openrin/admin-ui";
import { RinButton, RinColumn, RinRow } from "@openrin/ui";
import { Activity, Check, Download, FileText, ImageDown, Plus, Trash2, X } from "lucide-vue-next";
import { defineAsyncComponent } from "vue";
import FriendListItem from "./FriendListItem.vue";
import { ADMIN_FRIENDS_PAGE_SIZE, useFriendsPage } from "./use-friends-page.ts";

const FriendsNoticeDialog = defineAsyncComponent(() => import("./FriendsNoticeDialog.vue"));
const FriendEditorDialog = defineAsyncComponent(() => import("./FriendEditorDialog.vue"));
const FriendMoveDialog = defineAsyncComponent(() => import("./FriendMoveDialog.vue"));

const {
  t,
  highlightedId,
  checking,
  localizingAvatars,
  compressingAvatars,
  compressProgress,
  savingFriend,
  dialogOpen,
  editingFriendId,
  form,
  noticeDialogOpen,
  noticeMd,
  savingNotice,
  moveDialogOpen,
  movingFriend,
  movingFriendPosition,
  submitMoveFriend,
  page,
  items,
  pagedItems,
  loading,
  hasLoaded,
  batch,
  canBatchApprove,
  canBatchReject,
  canBatchLocalize,
  goToPage,
  openCreateDialog,
  openEditDialog,
  saveFriend,
  saveNotice,
  setStatus,
  runBatchFriends,
  confirmBatchAction,
  getFriendMenuItems,
  checkAllHealth,
  localizeAvatars,
  recompressAvatars,
  reordering,
  draggingId,
  dragOverId,
  onDragStart,
  onDragOver,
  onDragLeave,
  onDrop,
  onDragEnd,
} = useFriendsPage();

useTopbarPublicLink(() => ({
  href: "/friends",
  label: t("adminFriends.visitPage"),
  title: t("adminFriends.visitPage"),
  icon: "external-link",
}));
</script>

<template>
  <RinColumn :gap="6" :class="{ 'admin-has-batch-bar': batch.hasSelection.value }">
    <RinRow :gap="3" align="center" justify="between" wrap>
      <RinRow :gap="2" align="center" wrap>
        <AdminBatchControls
          :selecting="batch.selecting.value"
          :total="pagedItems.length"
          :selected-count="batch.selectedCount.value"
          :all-selected="batch.allSelected.value"
          :some-selected="batch.someSelected.value"
          :disabled="batch.effectiveBusy.value"
          @enter="batch.enterSelection"
          @exit="batch.exitSelection"
          @toggle-all="batch.toggleAll"
        />
      </RinRow>
      <RinRow :gap="2" align="center" wrap>
        <RinButton variant="secondary" size="sm" @click="noticeDialogOpen = true">
          <FileText :size="14" />
          <span>{{ t("adminFriends.noticeButton") }}</span>
        </RinButton>
        <RinButton
          variant="secondary"
          size="sm"
          :disabled="compressingAvatars || checking || items.length === 0"
          @click="recompressAvatars()"
        >
          <ImageDown :size="14" />
          <span>{{
            compressingAvatars
              ? compressProgress && compressProgress.total > 0
                ? t("adminFriends.compressingProgress", compressProgress)
                : t("adminFriends.compressingAvatars")
              : t("adminFriends.compressAvatars")
          }}</span>
        </RinButton>
        <RinButton
          variant="secondary"
          size="sm"
          :loading="checking"
          :disabled="checking || items.length === 0"
          @click="checkAllHealth"
        >
          <Activity v-if="!checking" :size="14" />
          <span>{{ checking ? t("adminFriends.checking") : t("adminFriends.checkHealth") }}</span>
        </RinButton>
        <RinButton size="sm" @click="openCreateDialog">
          <Plus :size="14" />
          <span>{{ t("adminFriends.addButton") }}</span>
        </RinButton>
      </RinRow>
    </RinRow>

    <FriendsNoticeDialog
      v-if="noticeDialogOpen"
      v-model:open="noticeDialogOpen"
      v-model="noticeMd"
      :saving="savingNotice"
      @submit="saveNotice"
    />

    <FriendEditorDialog
      v-if="dialogOpen"
      v-model:open="dialogOpen"
      :editing-friend-id="editingFriendId"
      :saving="savingFriend"
      :form="form"
      @submit="saveFriend"
    />

    <FriendMoveDialog
      v-if="moveDialogOpen"
      v-model:open="moveDialogOpen"
      :friend-name="movingFriend?.name ?? ''"
      :current-position="movingFriendPosition"
      :total="items.length"
      :saving="reordering"
      @submit="submitMoveFriend"
    />

    <AdminListState
      class="rin-friends-grid"
      layout="grid"
      :cols="2"
      :loading="loading"
      :has-loaded="hasLoaded"
      :empty="items.length === 0"
      :loading-text="t('common.loading')"
      :empty-title="t('adminFriends.empty')"
    >
      <FriendListItem
        v-for="f in pagedItems"
        :key="f.id"
        :friend="f"
        :can-drag="pagedItems.length > 1"
        :highlighted="highlightedId === f.id"
        :selecting="batch.selecting.value"
        :selected="batch.isSelected(f.id)"
        :busy="batch.effectiveBusy.value"
        :reordering="reordering"
        :dragging="draggingId === f.id"
        :drag-over="dragOverId === f.id"
        :menu-items="getFriendMenuItems(f)"
        @item-click="batch.handleItemClick(f.id, $event)"
        @select="(checked, ev) => batch.toggleItem(f.id, checked, ev)"
        @approve="setStatus(f.id, 'approved')"
        @edit="openEditDialog(f)"
        @drag-start="onDragStart(f.id, $event)"
        @drag-over="onDragOver(f.id, $event)"
        @drag-leave="onDragLeave(f.id, $event)"
        @drop="onDrop(f.id, $event)"
        @drag-end="onDragEnd"
      />
    </AdminListState>

    <AdminPagination
      :page="page"
      :page-size="ADMIN_FRIENDS_PAGE_SIZE"
      :total="items.length"
      :loading="loading"
      @change="goToPage"
    />

    <AdminBatchBar
      :open="batch.hasSelection.value"
      :selected-count="batch.selectedCount.value"
      :busy="batch.effectiveBusy.value"
      @clear="batch.clearSelection"
    >
      <template #actions>
        <RinButton
          v-if="canBatchLocalize"
          type="button"
          variant="secondary"
          size="sm"
          :disabled="batch.effectiveBusy.value"
          @click="void localizeAvatars(batch.selectedItems.value.map((item) => item.id), true)"
        >
          <Download :size="14" />
          <span>{{
            localizingAvatars
              ? t("adminFriends.localizingAvatars")
              : t("adminFriends.localizeAvatars")
          }}</span>
        </RinButton>
        <RinButton
          v-if="canBatchApprove"
          type="button"
          variant="secondary"
          size="sm"
          :disabled="batch.effectiveBusy.value"
          @click="void runBatchFriends('approve')"
        >
          <Check :size="14" />
          <span>{{ t("adminFriends.batchApprove") }}</span>
        </RinButton>
        <RinButton
          v-if="canBatchReject"
          type="button"
          variant="secondary"
          size="sm"
          :disabled="batch.effectiveBusy.value"
          @click="void confirmBatchAction('reject')"
        >
          <X :size="14" />
          <span>{{ t("adminFriends.batchReject") }}</span>
        </RinButton>
        <RinButton
          type="button"
          variant="danger"
          size="sm"
          :disabled="batch.effectiveBusy.value"
          @click="void confirmBatchAction('delete')"
        >
          <Trash2 :size="14" />
          <span>{{ t("adminFriends.batchDelete") }}</span>
        </RinButton>
      </template>
    </AdminBatchBar>
  </RinColumn>
</template>

<style scoped lang="less">
.rin-friends-grid {
  &[data-cols="2"],
  :deep(.rin-grid[data-cols="2"]) {
    grid-template-columns: minmax(0, 1fr);

    @media (min-width: 1024px) {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
}
</style>
