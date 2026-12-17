<script setup lang="ts">
import {
  AdminBatchBar,
  AdminBatchControls,
  AdminListState,
  coreApi,
  toastApiError,
  useAdminI18n,
  useAvatarUpload,
  useBatchSelection,
  useCachedList,
} from "@openrin/admin-sdk";
import type { FriendBatchAction, FriendDTO, FriendStatus } from "@openrin/contracts";
import { renderMarkdownEdgeFallback } from "@openrin/markdown/edge";
import {
  confirmDialog,
  RinAvatarUpload,
  RinBadge,
  RinButton,
  RinCard,
  RinCheckbox,
  RinColumn,
  RinDialog,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinGrid,
  RinImage,
  RinInput,
  RinRow,
  RinSelect,
  RinTextarea,
  toast,
} from "@openrin/ui";
import {
  Activity,
  Check,
  Download,
  ExternalLink,
  FileText,
  Pencil,
  Plus,
  Trash2,
  X,
} from "lucide-vue-next";
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { friendsApi } from "./api.ts";

const { t } = useAdminI18n();
const route = useRoute();
const { uploadAvatar, avatarLabels } = useAvatarUpload();

const highlightedId = computed(() => {
  const raw = route.query.highlight;
  const parsed = typeof raw === "string" ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : null;
});

const checking = ref(false);
const localizingAvatars = ref(false);
const savingFriend = ref(false);
const dialogOpen = ref(false);
const editingFriendId = ref<number | null>(null);

const name = ref("");
const siteUrl = ref("");
const avatarUrl = ref("");
const rssUrl = ref("");
const description = ref("");
const friendStatus = ref<FriendStatus>("approved");

const noticeDialogOpen = ref(false);
const noticeMd = ref("");
const savingNotice = ref(false);

const noticePreviewHtml = computed(() =>
  noticeMd.value.trim() ? renderMarkdownEdgeFallback(noticeMd.value).renderedHtml : "",
);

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

const { items, loading, hasLoaded, load, optimisticRemove } = useCachedList<FriendDTO>({
  peek: () => friendsApi.peekAdminFriends()?.items,
  fetch: async (force = false) => {
    const [friendsRes, settingsRes] = await Promise.all([
      friendsApi.listAdminFriends(force),
      coreApi.getAdminSettings(),
    ]);
    noticeMd.value = String((settingsRes.sections.friends?.noticeMd as string | undefined) ?? "");
    return friendsRes.items;
  },
  errorMessage: () => t("adminFriends.loadFailed"),
});

const cachedSettings = coreApi.peekAdminSettings();
if (cachedSettings) {
  noticeMd.value = String((cachedSettings.sections.friends?.noticeMd as string | undefined) ?? "");
}

watch(
  [highlightedId, () => items.value.length],
  async ([id]) => {
    if (!id) return;
    await nextTick();
    document
      .getElementById(`friend-${id}`)
      ?.scrollIntoView({ behavior: "smooth", block: "center" });
  },
  { immediate: true },
);

const batch = useBatchSelection(items, {
  isBusy: () => checking.value || localizingAvatars.value,
});
const canBatchApprove = computed(() =>
  batch.selectedItems.value.some((item) => item.status !== "approved"),
);
const canBatchReject = computed(() =>
  batch.selectedItems.value.some((item) => item.status !== "rejected"),
);
const canBatchLocalize = computed(() =>
  batch.selectedItems.value.some((item) => isExternalAvatarUrl(item.avatarUrl)),
);

const friendStatusOptions = computed(() => [
  { value: "pending", label: t("adminFriends.statusPending") },
  { value: "approved", label: t("adminFriends.statusApproved") },
  { value: "rejected", label: t("adminFriends.statusRejected") },
]);

function isExternalAvatarUrl(url: string): boolean {
  return /^https?:\/\//i.test(url.trim());
}

onMounted(() => load());

function openCreateDialog() {
  editingFriendId.value = null;
  name.value = "";
  siteUrl.value = "";
  avatarUrl.value = "";
  rssUrl.value = "";
  description.value = "";
  friendStatus.value = "approved";
  dialogOpen.value = true;
}

function openEditDialog(f: FriendDTO) {
  editingFriendId.value = f.id;
  name.value = f.name;
  siteUrl.value = f.siteUrl;
  avatarUrl.value = f.avatarUrl;
  rssUrl.value = f.rssUrl ?? "";
  description.value = f.description;
  friendStatus.value = f.status;
  dialogOpen.value = true;
}

async function saveFriend() {
  if (savingFriend.value) return;
  savingFriend.value = true;
  const targetId = editingFriendId.value;
  try {
    if (targetId !== null) {
      const res = await friendsApi.updateFriend(targetId, {
        name: name.value.trim(),
        siteUrl: siteUrl.value.trim(),
        avatarUrl: avatarUrl.value.trim(),
        rssUrl: rssUrl.value.trim() ? rssUrl.value.trim() : null,
        description: description.value.trim(),
        status: friendStatus.value,
      });
      items.value = items.value.map((item) => (item.id === targetId ? res.friend : item));
      dialogOpen.value = false;
      toast.success(t("adminFriends.updateSuccess"));
    } else {
      await friendsApi.createFriend({
        name: name.value.trim(),
        siteUrl: siteUrl.value.trim(),
        avatarUrl: avatarUrl.value.trim(),
        rssUrl: rssUrl.value.trim() ? rssUrl.value.trim() : null,
        description: description.value.trim(),
        status: "approved",
        sortOrder: 0,
      });
      dialogOpen.value = false;
      await load(true);
    }
  } catch (err) {
    toastApiError(
      err,
      t(targetId !== null ? "adminFriends.updateFailed" : "adminFriends.createFailed"),
    );
  } finally {
    savingFriend.value = false;
  }
}

async function saveNotice() {
  savingNotice.value = true;
  try {
    await coreApi.updateSiteSettings({
      sections: {
        friends: {
          noticeMd: noticeMd.value,
        },
      },
    });
    noticeDialogOpen.value = false;
    toast.success(t("adminFriends.noticeSaved"));
  } catch (err) {
    toastApiError(err, t("adminFriends.noticeSaveFailed"));
  } finally {
    savingNotice.value = false;
  }
}

async function setStatus(id: number, status: FriendStatus) {
  const idx = items.value.findIndex((item) => item.id === id);
  if (idx === -1) return;
  const prev = items.value[idx];
  if (!prev) return;
  items.value[idx] = { ...prev, status };

  try {
    await friendsApi.updateFriend(id, { status });
  } catch (err) {
    const currentIdx = items.value.findIndex((item) => item.id === id);
    if (currentIdx !== -1) {
      items.value[currentIdx] = prev;
    }
    toastApiError(err, t("common.error"));
  }
}

async function remove(id: number) {
  const ok = await optimisticRemove(id, () => friendsApi.deleteFriend(id), {
    fallbackError: t("common.error"),
  });
  if (ok) batch.removeFromSelection(id);
}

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

async function confirmBatchReject() {
  const ok = await confirmDialog({
    title: t("adminConfirm.batchRejectFriendsTitle"),
    description: t("adminConfirm.batchRejectFriendsDesc", { count: batch.selectedCount.value }),
    confirmLabel: t("adminFriends.batchReject"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (ok) await runBatchFriends("reject");
}

async function confirmBatchDelete() {
  const ok = await confirmDialog({
    title: t("adminConfirm.batchDeleteFriendsTitle"),
    description: t("adminConfirm.batchDeleteFriendsDesc", { count: batch.selectedCount.value }),
    confirmLabel: t("adminFriends.batchDelete"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (ok) await runBatchFriends("delete");
}

async function confirmReject(f: FriendDTO) {
  const ok = await confirmDialog({
    title: t("adminConfirm.rejectFriendTitle"),
    description: t("adminConfirm.rejectFriendDesc", { name: f.name }),
    confirmLabel: t("adminComments.reject"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (ok) {
    await setStatus(f.id, "rejected");
  }
}

async function confirmRemove(f: FriendDTO) {
  const ok = await confirmDialog({
    title: t("adminConfirm.deleteFriendTitle"),
    description: t("adminConfirm.deleteFriendDesc", { name: f.name }),
    confirmLabel: t("common.delete"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (ok) {
    await remove(f.id);
  }
}

function getFriendMenuItems(f: FriendDTO): RinDropdownMenuItem[] {
  const menu: RinDropdownMenuItem[] = [
    {
      id: "edit",
      label: t("adminFriends.editButton"),
      icon: Pencil,
      onSelect: () => {
        openEditDialog(f);
      },
    },
    {
      id: "open",
      label: t("common.openInNewTab"),
      icon: ExternalLink,
      onSelect: () => {
        window.open(f.siteUrl, "_blank", "noopener,noreferrer");
      },
    },
  ];
  if (isExternalAvatarUrl(f.avatarUrl)) {
    menu.push({
      id: "localize-avatar",
      label: t("adminFriends.localizeAvatarSingle"),
      icon: Download,
      onSelect: () => {
        void localizeAvatars([f.id], false);
      },
    });
  }
  if (f.status !== "rejected") {
    menu.push({
      id: "reject",
      label: t("adminComments.reject"),
      icon: X,
      tone: "danger",
      onSelect: () => {
        void confirmReject(f);
      },
    });
  }
  menu.push({
    id: "delete",
    label: t("common.delete"),
    icon: Trash2,
    tone: "danger",
    onSelect: () => {
      void confirmRemove(f);
    },
  });
  return menu;
}

async function checkAllHealth() {
  checking.value = true;
  try {
    await friendsApi.checkFriendsHealth();
    await load(true);
  } finally {
    checking.value = false;
  }
}

async function localizeAvatars(ids: number[], clearBatchSelection: boolean) {
  if (ids.length === 0 || localizingAvatars.value) return;
  localizingAvatars.value = true;
  try {
    const res = await friendsApi.localizeFriendAvatars(ids);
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
    if (clearBatchSelection) {
      batch.clearSelection();
    }

    if (res.localizedCount === 0 && res.failedCount === 0) {
      toast.info(t("adminFriends.localizeNoneNeeded"));
    } else if (res.localizedCount > 0) {
      const parts = [t("adminFriends.localizeSummary", { localized: res.localizedCount })];
      if (res.skippedCount > 0) {
        parts.push(t("adminFriends.localizeSkipped", { count: res.skippedCount }));
      }
      if (res.failedCount > 0) {
        parts.push(t("adminFriends.localizeFailed", { count: res.failedCount }));
      }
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

    <RinDialog v-model:open="noticeDialogOpen" :title="t('adminFriends.noticeTitle')" size="lg">
      <form @submit.prevent="saveNotice">
        <RinColumn :gap="4">
          <RinTextarea
            v-model="noticeMd"
            :rows="7"
            :placeholder="t('adminFriends.noticePlaceholder')"
          />
          <RinColumn v-if="noticePreviewHtml" :gap="2">
            <span class="rin-field-label">{{ t("adminFriends.noticePreview") }}</span>
            <RinCard variant="bordered" padding="md">
              <div class="rin-prose" style="font-size: 0.875rem;" v-html="noticePreviewHtml" />
            </RinCard>
          </RinColumn>
          <span v-else class="rin-text" data-size="xs" data-tone="muted">
            {{ t("adminFriends.noticeEmptyHint") }}
          </span>
          <RinRow :gap="2" justify="end">
            <RinButton type="button" variant="secondary" size="sm" @click="noticeDialogOpen = false">
              {{ t("common.cancel") }}
            </RinButton>
            <RinButton type="submit" size="sm" :disabled="savingNotice">
              {{ savingNotice ? t("common.saving") : t("common.save") }}
            </RinButton>
          </RinRow>
        </RinColumn>
      </form>
    </RinDialog>

    <RinDialog
      v-model:open="dialogOpen"
      :title="editingFriendId !== null ? t('adminFriends.editHeading') : t('adminFriends.addHeading')"
      size="md"
    >
      <form @submit.prevent="saveFriend">
        <RinColumn :gap="3">
          <RinGrid :cols="2" :gap="3">
            <RinInput v-model="name" required :label="t('adminFriends.name')" placeholder="Example Blog" />
            <RinInput v-model="siteUrl" type="url" required :label="t('adminFriends.siteUrl')" placeholder="https://example.com" />
          </RinGrid>
          <RinAvatarUpload
            v-model="avatarUrl"
            :upload-fn="uploadAvatar"
            :label="t('adminFriends.avatarUrl')"
            :labels="avatarLabels"
            placeholder="https://example.com/avatar.png"
            shape="circle"
          />
          <RinGrid :cols="editingFriendId !== null ? 2 : 1" :gap="3">
            <RinInput
              v-model="rssUrl"
              type="url"
              :label="t('adminFriends.rssUrl')"
              placeholder="https://example.com/feed.xml"
            />
            <RinSelect
              v-if="editingFriendId !== null"
              :model-value="friendStatus"
              :label="t('adminFriends.status')"
              :options="friendStatusOptions"
              @update:model-value="friendStatus = $event as FriendStatus"
            />
          </RinGrid>
          <RinTextarea v-model="description" :rows="2" :label="t('adminFriends.description')" />
          <RinRow :gap="2" justify="end">
            <RinButton type="button" variant="secondary" size="sm" :disabled="savingFriend" @click="dialogOpen = false">
              {{ t("common.cancel") }}
            </RinButton>
            <RinButton type="submit" size="sm" :disabled="savingFriend">
              <Check v-if="editingFriendId !== null" :size="14" />
              <Plus v-else :size="14" />
              <span>{{ savingFriend ? t("common.saving") : editingFriendId !== null ? t("common.save") : t("adminFriends.addButton") }}</span>
            </RinButton>
          </RinRow>
        </RinColumn>
      </form>
    </RinDialog>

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
              <a :href="f.siteUrl" target="_blank" rel="noopener noreferrer" class="rin-text" data-size="sm" data-weight="semibold" data-truncate="true">
                {{ f.name }}
              </a>
              <RinBadge :tone="f.status === 'approved' ? 'success' : f.status === 'pending' ? 'warning' : 'muted'">
                {{ statusLabel(f.status) }}
              </RinBadge>
              <RinBadge :tone="f.healthStatus === 'healthy' ? 'success' : 'muted'">
                {{ healthLabel(f.healthStatus) }}
              </RinBadge>
            </RinRow>
            <span class="rin-text" data-size="xs" data-tone="muted" data-truncate="true">{{ f.description || f.siteUrl }}</span>
          </RinColumn>
          <RinRow :gap="1" align="center" style="flex-shrink: 0;">
            <RinButton
              v-if="f.status !== 'approved'"
              size="sm"
              variant="ghost"
              :title="t('adminComments.approve')"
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
            localizingAvatars ? t("adminFriends.localizingAvatars") : t("adminFriends.localizeAvatars")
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
          @click="void confirmBatchReject()"
        >
          <X :size="14" />
          <span>{{ t("adminFriends.batchReject") }}</span>
        </RinButton>
        <RinButton
          type="button"
          variant="danger"
          size="sm"
          :disabled="batch.effectiveBusy.value"
          @click="void confirmBatchDelete()"
        >
          <Trash2 :size="14" />
          <span>{{ t("adminFriends.batchDelete") }}</span>
        </RinButton>
      </template>
    </AdminBatchBar>
  </RinColumn>
</template>
