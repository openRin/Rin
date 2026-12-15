<script setup lang="ts">
import type { FriendDTO, FriendStatus } from "@rin/contracts";
import { renderMarkdownEdgeFallback } from "@rin/markdown/edge";
import {
  RinAvatarUpload,
  RinBadge,
  RinButton,
  RinCard,
  RinColumn,
  RinDialog,
  RinEmptyState,
  RinGrid,
  RinInput,
  RinRow,
  RinTextarea,
  toast,
} from "@rin/ui";
import { Activity, Check, FileText, Plus, Trash2, X } from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAvatarUpload } from "../lib/avatar-upload.ts";
import { useAdminI18n } from "../lib/i18n.ts";

const { t } = useAdminI18n();
const { uploadAvatar, avatarLabels } = useAvatarUpload();

const items = ref<FriendDTO[]>([]);
const loading = ref(true);
const checking = ref(false);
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

async function load() {
  loading.value = true;
  try {
    const [friendsRes, settingsRes] = await Promise.all([
      apiClient.listAdminFriends(),
      apiClient.getAdminSettings(),
    ]);
    items.value = friendsRes.items;
    noticeMd.value = settingsRes.friends.noticeMd ?? "";
  } catch (err) {
    toast.error(err instanceof ApiClientError ? err.message : t("adminFriends.loadFailed"));
  } finally {
    loading.value = false;
  }
}

onMounted(load);

async function create() {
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
    toast.error(err instanceof ApiClientError ? err.message : t("adminFriends.createFailed"));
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
    toast.error(err instanceof ApiClientError ? err.message : t("adminFriends.noticeSaveFailed"));
  } finally {
    savingNotice.value = false;
  }
}

async function setStatus(id: number, status: FriendStatus) {
  await apiClient.updateFriend(id, { status });
  await load();
}

async function remove(id: number) {
  await apiClient.deleteFriend(id);
  await load();
}

async function checkAllHealth() {
  checking.value = true;
  try {
    await apiClient.checkFriendsHealth();
    await load();
  } finally {
    checking.value = false;
  }
}
</script>

<template>
  <RinColumn :gap="6">
    <RinRow :gap="3" align="center" justify="end" wrap>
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
            <RinButton type="button" variant="secondary" size="sm" @click="dialogOpen = false">
              {{ t("common.cancel") }}
            </RinButton>
            <RinButton type="submit" size="sm">
              <Plus :size="14" />
              <span>{{ t("adminFriends.addButton") }}</span>
            </RinButton>
          </RinRow>
        </RinColumn>
      </form>
    </RinDialog>

    <div v-if="loading" class="admin-loading">{{ t("common.loading") }}</div>
    <RinEmptyState v-else-if="items.length === 0" :title="t('adminFriends.empty')" />

    <RinGrid v-else :cols="2" :gap="3">
      <RinCard v-for="f in items" :key="f.id" variant="elevated" padding="md">
        <RinRow :gap="3" align="start">
          <span class="rin-avatar" data-size="lg">
            <img :src="f.avatarUrl" :alt="f.name" />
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
            <RinButton v-if="f.status !== 'rejected'" size="sm" variant="ghost" :title="t('adminComments.reject')" @click="setStatus(f.id, 'rejected')">
              <X :size="14" class="rin-text" data-tone="muted" />
            </RinButton>
            <RinButton size="sm" variant="ghost" :title="t('common.delete')" @click="remove(f.id)">
              <Trash2 :size="14" class="rin-text" data-tone="danger" />
            </RinButton>
          </RinRow>
        </RinRow>
      </RinCard>
    </RinGrid>
  </RinColumn>
</template>
