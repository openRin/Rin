<script setup lang="ts">
import { AdminBatchBar, AdminBatchControls, AdminListState } from "@openrin/admin-ui";
import type { FriendDTO, FriendStatus } from "@openrin/blog-core/contracts";
import {
  RinBadge,
  RinButton,
  RinCard,
  RinCheckbox,
  RinColumn,
  RinDropdownMenu,
  RinImage,
  RinRow,
} from "@openrin/ui";
import { Activity, Check, Download, FileText, Pencil, Plus, Trash2, X } from "lucide-vue-next";
import FriendEditorDialog from "./FriendEditorDialog.vue";
import FriendsNoticeDialog from "./FriendsNoticeDialog.vue";
import { useFriendsPage } from "./use-friends-page.ts";

const {
  t,
  highlightedId,
  checking,
  localizingAvatars,
  savingFriend,
  dialogOpen,
  editingFriendId,
  form,
  noticeDialogOpen,
  noticeMd,
  savingNotice,
  items,
  loading,
  hasLoaded,
  batch,
  canBatchApprove,
  canBatchReject,
  canBatchLocalize,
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
} = useFriendsPage();

function statusLabel(status: FriendStatus): string {
  switch (status) {
    case "approved":
      return t("adminFriends.statusApproved");
    case "rejected":
      return t("adminFriends.statusRejected");
    default:
      return t("adminFriends.statusPending");
  }
}

function healthLabel(health: FriendDTO["healthStatus"]): string {
  switch (health) {
    case "healthy":
      return t("adminFriends.healthHealthy");
    case "unreachable":
      return t("adminFriends.healthUnreachable");
    default:
      return t("adminFriends.healthUnknown");
  }
}
</script>

<template>
  <RinColumn :gap="6" :class="{ 'admin-has-batch-bar': batch.hasSelection.value }">
    <RinRow :gap="3" align="center" justify="between" wrap>
      <RinRow :gap="2" align="center" wrap>
        <AdminBatchControls
          :selecting="batch.selecting.value"
          :total="items.length"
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
        <RinButton variant="secondary" size="sm" :disabled="checking" @click="checkAllHealth">
          <Activity :size="14" />
          <span>{{ checking ? t("adminFriends.checking") : t("adminFriends.checkHealth") }}</span>
        </RinButton>
        <RinButton size="sm" @click="openCreateDialog">
          <Plus :size="14" />
          <span>{{ t("adminFriends.addButton") }}</span>
        </RinButton>
      </RinRow>
    </RinRow>

    <FriendsNoticeDialog
      v-model:open="noticeDialogOpen"
      v-model="noticeMd"
      :saving="savingNotice"
      @submit="saveNotice"
    />

    <FriendEditorDialog
      v-model:open="dialogOpen"
      :editing-friend-id="editingFriendId"
      :saving="savingFriend"
      :form="form"
      @submit="saveFriend"
    />

    <AdminListState
      layout="grid"
      :cols="2"
      :loading="loading"
      :has-loaded="hasLoaded"
      :empty="items.length === 0"
      :loading-text="t('common.loading')"
      :empty-title="t('adminFriends.empty')"
    >
      <RinCard
        v-for="f in items"
        :id="`friend-${f.id}`"
        :key="f.id"
        variant="elevated"
        padding="md"
        class="admin-selectable-item"
        :class="{ 'admin-card-highlighted': highlightedId === f.id }"
        :data-selecting="batch.selecting.value ? 'true' : 'false'"
        :data-selected="batch.isSelected(f.id) ? 'true' : 'false'"
        @click="batch.handleItemClick(f.id, $event)"
      >
        <RinRow :gap="3" align="start">
          <RinCheckbox
            v-if="batch.selecting.value"
            class="admin-select-checkbox"
            :model-value="batch.isSelected(f.id)"
            :disabled="batch.effectiveBusy.value"
            :aria-label="t('adminBatch.selectItem', { label: f.name })"
            @select="(checked, ev) => batch.toggleItem(f.id, checked, ev)"
          />
          <span class="rin-avatar" data-size="lg">
            <RinImage :src="f.avatarUrl" :alt="f.name" size="xs" />
          </span>
          <RinColumn :gap="1" style="min-width: 0; flex: 1 1 0%;">
            <RinRow :gap="2" align="center" wrap>
              <a
                :href="f.siteUrl"
                target="_blank"
                rel="noopener noreferrer"
                class="rin-text"
                data-size="sm"
                data-weight="semibold"
                data-truncate="true"
              >
                {{ f.name }}
              </a>
              <RinBadge
                :tone="
                  f.status === 'approved' ? 'success' : f.status === 'pending' ? 'warning' : 'muted'
                "
              >
                {{ statusLabel(f.status) }}
              </RinBadge>
              <RinBadge :tone="f.healthStatus === 'healthy' ? 'success' : 'muted'">
                {{ healthLabel(f.healthStatus) }}
              </RinBadge>
            </RinRow>
            <span class="rin-text" data-size="xs" data-tone="muted" data-truncate="true">{{
              f.description || f.siteUrl
            }}</span>
          </RinColumn>
          <RinRow :gap="1" align="center" style="flex-shrink: 0;">
            <RinButton
              v-if="f.status !== 'approved'"
              size="sm"
              variant="ghost"
              :title="t('adminFriends.batchApprove')"
              @click="setStatus(f.id, 'approved')"
            >
              <Check :size="14" class="rin-text" data-tone="success" />
            </RinButton>
            <RinButton
              size="sm"
              variant="ghost"
              :title="t('adminFriends.editButton')"
              :aria-label="t('adminFriends.editButton')"
              @click="openEditDialog(f)"
            >
              <Pencil :size="14" />
            </RinButton>
            <RinDropdownMenu :items="getFriendMenuItems(f)" :aria-label="t('common.moreActions')" />
          </RinRow>
        </RinRow>
      </RinCard>
    </AdminListState>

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
