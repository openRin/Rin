<script setup lang="ts">
import type { FriendDTO, FriendStatus, UserDTO } from "@rin/contracts";
import { RinBadge, RinButton, RinCard, RinEmptyState, RinInput } from "@rin/ui";
import { Activity, Check, Plus, Trash2, X } from "lucide-vue-next";
import { onMounted, ref } from "vue";
import AdminShell from "../components/AdminShell.vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { ensureCurrentUser } from "../lib/session.ts";

const { t } = useAdminI18n();
const me = ref<UserDTO | null>(null);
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

onMounted(async () => {
  try {
    me.value = await ensureCurrentUser();
    await load();
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : t("adminFriends.authFailed");
    loading.value = false;
  }
});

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
  <AdminShell v-if="me" :user="me" :title="t('adminFriends.title')">
    <div class="space-y-6">
      <div class="flex items-center justify-between gap-4">
        <h2 class="text-sm font-semibold text-[var(--rin-text)]">{{ t("adminFriends.addHeading") }}</h2>
        <RinButton variant="secondary" size="sm" :disabled="checking" @click="checkAllHealth">
          <Activity class="w-3.5 h-3.5" />
          <span>{{ checking ? t("adminFriends.checking") : t("adminFriends.checkHealth") }}</span>
        </RinButton>
      </div>

      <RinCard variant="elevated" padding="md">
        <form class="space-y-3" @submit.prevent="create">
          <div class="grid gap-3 sm:grid-cols-2">
            <RinInput v-model="name" required :label="t('adminFriends.name')" placeholder="Example Blog" />
            <RinInput v-model="siteUrl" type="url" required :label="t('adminFriends.siteUrl')" placeholder="https://example.com" />
          </div>
          <div class="grid gap-3 sm:grid-cols-2">
            <RinInput v-model="avatarUrl" type="url" required :label="t('adminFriends.avatarUrl')" placeholder="https://example.com/avatar.png" />
            <RinInput v-model="rssUrl" type="url" :label="t('adminFriends.rssUrl')" placeholder="https://example.com/rss.xml" />
          </div>
          <RinInput v-model="description" :label="t('adminFriends.description')" />
          <div class="flex justify-end">
            <RinButton type="submit" size="sm">
              <Plus class="w-3.5 h-3.5" />
              <span>{{ t("adminFriends.addButton") }}</span>
            </RinButton>
          </div>
        </form>
      </RinCard>

      <p v-if="errorMsg" class="text-xs text-[var(--rin-danger)]">{{ errorMsg }}</p>

      <div v-if="loading" class="text-xs text-[var(--rin-text-muted)]">{{ t("common.loading") }}</div>
      <RinEmptyState v-else-if="items.length === 0" :title="t('adminFriends.empty')" />

      <div v-else class="grid gap-3 md:grid-cols-2">
        <RinCard v-for="f in items" :key="f.id" variant="elevated" padding="md">
          <div class="flex items-start gap-3">
            <img :src="f.avatarUrl" :alt="f.name" class="w-10 h-10 rounded-full object-cover border border-[var(--rin-border)]" />
            <div class="min-w-0 flex-1 space-y-1">
              <div class="flex flex-wrap items-center gap-2">
                <a :href="f.siteUrl" target="_blank" rel="noopener noreferrer" class="text-sm font-semibold hover:underline truncate">
                  {{ f.name }}
                </a>
                <RinBadge :tone="f.status === 'approved' ? 'success' : f.status === 'pending' ? 'warning' : 'muted'">
                  {{ statusLabel(f.status) }}
                </RinBadge>
                <RinBadge :tone="f.healthStatus === 'healthy' ? 'success' : 'muted'">
                  {{ healthLabel(f.healthStatus) }}
                </RinBadge>
              </div>
              <p class="text-xs text-[var(--rin-text-muted)] truncate">{{ f.description || f.siteUrl }}</p>
            </div>
            <div class="flex items-center gap-1 shrink-0">
              <RinButton v-if="f.status !== 'approved'" size="sm" variant="ghost" :title="t('adminComments.approve')" @click="setStatus(f.id, 'approved')">
                <Check class="w-3.5 h-3.5 text-emerald-600" />
              </RinButton>
              <RinButton v-if="f.status !== 'rejected'" size="sm" variant="ghost" :title="t('adminComments.reject')" @click="setStatus(f.id, 'rejected')">
                <X class="w-3.5 h-3.5 text-amber-600" />
              </RinButton>
              <RinButton size="sm" variant="ghost" :title="t('common.delete')" @click="remove(f.id)">
                <Trash2 class="w-3.5 h-3.5 text-[var(--rin-danger)]" />
              </RinButton>
            </div>
          </div>
        </RinCard>
      </div>
    </div>
  </AdminShell>
</template>
