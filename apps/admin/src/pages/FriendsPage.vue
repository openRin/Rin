<script setup lang="ts">
import type { FriendDTO, FriendStatus } from "@rin/contracts";
import {
  RinAlert,
  RinBadge,
  RinButton,
  RinCard,
  RinColumn,
  RinEmptyState,
  RinGrid,
  RinInput,
  RinRow,
} from "@rin/ui";
import { Activity, Check, Plus, Trash2, X } from "lucide-vue-next";
import { onMounted, ref } from "vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";

const { t } = useAdminI18n();
const items = ref<FriendDTO[]>([]);
const loading = ref(true);
const checking = ref(false);
const errorMsg = ref("");

const name = ref("");
const siteUrl = ref("");
const avatarUrl = ref("");
const rssUrl = ref("");
const description = ref("");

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
  errorMsg.value = "";
  try {
    const res = await apiClient.listAdminFriends();
    items.value = res.items;
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : t("adminFriends.loadFailed");
  } finally {
    loading.value = false;
  }
}

onMounted(load);

async function create() {
  errorMsg.value = "";
  try {
    await apiClient.createFriend({
      name: name.value.trim(),
      siteUrl: siteUrl.value.trim(),
      avatarUrl: avatarUrl.value.trim(),
      rssUrl: rssUrl.value.trim() || null,
      description: description.value.trim(),
      status: "approved",
      sortOrder: 0,
    });
    name.value = "";
    siteUrl.value = "";
    avatarUrl.value = "";
    rssUrl.value = "";
    description.value = "";
    await load();
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : t("adminFriends.createFailed");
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
    <RinRow :gap="4" align="center" justify="between">
      <h2 class="rin-text" data-size="sm" data-weight="semibold">{{ t("adminFriends.addHeading") }}</h2>
      <RinButton variant="secondary" size="sm" :disabled="checking" @click="checkAllHealth">
        <Activity width="14" height="14" />
        <span>{{ checking ? t("adminFriends.checking") : t("adminFriends.checkHealth") }}</span>
      </RinButton>
    </RinRow>

    <RinCard variant="elevated" padding="md">
      <form @submit.prevent="create">
        <RinColumn :gap="3">
          <RinGrid :cols="2" :gap="3">
            <RinInput v-model="name" required :label="t('adminFriends.name')" placeholder="Example Blog" />
            <RinInput v-model="siteUrl" type="url" required :label="t('adminFriends.siteUrl')" placeholder="https://example.com" />
          </RinGrid>
          <RinGrid :cols="2" :gap="3">
            <RinInput v-model="avatarUrl" type="url" required :label="t('adminFriends.avatarUrl')" placeholder="https://example.com/avatar.png" />
            <RinInput v-model="rssUrl" type="url" :label="t('adminFriends.rssUrl')" placeholder="https://example.com/rss.xml" />
          </RinGrid>
          <RinInput v-model="description" :label="t('adminFriends.description')" />
          <RinRow justify="end">
            <RinButton type="submit" size="sm">
              <Plus width="14" height="14" />
              <span>{{ t("adminFriends.addButton") }}</span>
            </RinButton>
          </RinRow>
        </RinColumn>
      </form>
    </RinCard>

    <RinAlert v-if="errorMsg" tone="error">{{ errorMsg }}</RinAlert>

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
              <Check width="14" height="14" class="rin-text" data-tone="success" />
            </RinButton>
            <RinButton v-if="f.status !== 'rejected'" size="sm" variant="ghost" :title="t('adminComments.reject')" @click="setStatus(f.id, 'rejected')">
              <X width="14" height="14" class="rin-text" data-tone="muted" />
            </RinButton>
            <RinButton size="sm" variant="ghost" :title="t('common.delete')" @click="remove(f.id)">
              <Trash2 width="14" height="14" class="rin-text" data-tone="danger" />
            </RinButton>
          </RinRow>
        </RinRow>
      </RinCard>
    </RinGrid>
  </RinColumn>
</template>
