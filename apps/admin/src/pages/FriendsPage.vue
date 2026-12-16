<script setup lang="ts">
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
  RinTextarea,
  toast,
} from "@openrin/ui";
import { Activity, Check, ExternalLink, FileText, Plus, Trash2, X } from "lucide-vue-next";
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import AdminBatchBar from "../components/AdminBatchBar.vue";
import AdminBatchControls from "../components/AdminBatchControls.vue";
import AdminListState from "../components/AdminListState.vue";
import { useBatchSelection } from "../composables/useBatchSelection.ts";
import { useCachedList } from "../composables/useCachedList.ts";
import { apiClient } from "../lib/api-client.ts";
import { useAvatarUpload } from "../lib/avatar-upload.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { toastApiError } from "../lib/ui-utils.ts";

const { t } = useAdminI18n();
const route = useRoute();
const { uploadAvatar, avatarLabels } = useAvatarUpload();

const highlightedId = computed(() => {
  const raw = route.query.highlight;
  const parsed = typeof raw === "string" ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : null;
});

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

const checking = ref(false);
const creating = ref(false);
const dialogOpen = ref(false);

const name = ref("");
const siteUrl = ref("");
const avatarUrl = ref("");
const description = ref("");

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
  peek: () => apiClient.peekAdminFriends()?.items,
  fetch: async (force = false) => {
    const [friendsRes, settingsRes] = await Promise.all([
      apiClient.listAdminFriends(force),
      apiClient.getAdminSettings(),
    ]);
    noticeMd.value = settingsRes.friends.noticeMd ?? "";
    return friendsRes.items;
  },
  errorMessage: () => t("adminFriends.loadFailed"),
});

const cachedSettings = apiClient.peekAdminSettings();
if (cachedSettings) {
  noticeMd.value = cachedSettings.friends.noticeMd ?? "";
}

const batch = useBatchSelection(items, { isBusy: () => checking.value });
const canBatchApprove = computed(() =>
  batch.selectedItems.value.some((item) => item.status !== "approved"),
);
const canBatchReject = computed(() =>
  batch.selectedItems.value.some((item) => item.status !== "rejected"),
);

onMounted(() => load());

async function create() {
  if (creating.value) return;
  creating.value = true;
  try {
    await apiClient.createFriend({
      name: name.value.trim(),
      siteUrl: siteUrl.value.trim(),
      avatarUrl: avatarUrl.value.trim(),
      description: description.value.trim(),
      status: "approved",
      sortOrder: 0,
    });
    name.value = "";
    siteUrl.value = "";
    avatarUrl.value = "";
    description.value = "";
    dialogOpen.value = false;
    await load();
  } catch (err) {
    toastApiError(err, t("adminFriends.createFailed"));
  } finally {
    creating.value = false;
  }
}

async function saveNotice() {
  savingNotice.value = true;
  try {
    await apiClient.updateSiteSettings({
      friends: {
        noticeMd: noticeMd.value,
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
    await apiClient.updateFriend(id, { status });
  } catch (err) {
    const currentIdx = items.value.findIndex((item) => item.id === id);
    if (currentIdx !== -1) {
      items.value[currentIdx] = prev;
    }
    toastApiError(err, t("common.error"));
  }
}

async function remove(id: number) {
  const ok = await optimisticRemove(id, () => apiClient.deleteFriend(id), {
    fallbackError: t("common.error"),
  });
  if (ok) batch.removeFromSelection(id);
}

async function runBatchFriends(action: FriendBatchAction) {
  const ids = batch.selectedItems.value.map((item) => item.id);
  if (ids.length === 0 || batch.effectiveBusy.value) return;
  batch.busy.value = true;
  try {
    const res = await apiClient.batchFriends({ ids, action });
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
      id: "open",
      label: t("common.openInNewTab"),
      icon: ExternalLink,
      onSelect: () => {
        window.open(f.siteUrl, "_blank", "noopener,noreferrer");
      },
    },
  ];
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
    await apiClient.checkFriendsHealth();
    await load(true);
  } finally {
    checking.value = false;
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
        <RinButton size="sm" @click="dialogOpen = true">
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

    <RinDialog v-model:open="dialogOpen" :title="t('adminFriends.addHeading')" size="md">
      <form @submit.prevent="create">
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
          <RinInput v-model="description" :label="t('adminFriends.description')" />
          <RinRow :gap="2" justify="end">
            <RinButton type="button" variant="secondary" size="sm" :disabled="creating" @click="dialogOpen = false">
              {{ t("common.cancel") }}
            </RinButton>
            <RinButton type="submit" size="sm" :disabled="creating">
              <Plus :size="14" />
              <span>{{ t("adminFriends.addButton") }}</span>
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
            <RinButton v-if="f.status !== 'approved'" size="sm" variant="ghost" :title="t('adminComments.approve')" @click="setStatus(f.id, 'approved')">
              <Check :size="14" class="rin-text" data-tone="success" />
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
