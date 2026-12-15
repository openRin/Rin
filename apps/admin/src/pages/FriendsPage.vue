<script setup lang="ts">
import type { FriendDTO, FriendStatus, UserDTO } from "@rin/contracts";
import { RinBadge, RinButton, RinCard, RinEmptyState, RinInput } from "@rin/ui";
import { Activity, Check, Plus, Trash2, X } from "lucide-vue-next";
import { onMounted, ref } from "vue";
import AdminShell from "../components/AdminShell.vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";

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

async function load() {
  loading.value = true;
  errorMsg.value = "";
  try {
    const res = await apiClient.listAdminFriends();
    items.value = res.items;
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : "Failed to load friends";
  } finally {
    loading.value = false;
  }
}

onMounted(async () => {
  try {
    const meRes = await apiClient.getMe();
    me.value = meRes.user;
    await load();
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : "Authentication failed";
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
    errorMsg.value = err instanceof ApiClientError ? err.message : "Failed to add friend";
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
  <AdminShell v-if="me" :user="me" title="Friend Links">
    <div class="space-y-6">
      <div class="flex items-center justify-between gap-4">
        <h2 class="text-sm font-semibold text-[var(--rin-text)]">Add Friend Link</h2>
        <RinButton variant="secondary" size="sm" :disabled="checking" @click="checkAllHealth">
          <Activity class="w-3.5 h-3.5" />
          <span>{{ checking ? "Checking..." : "Check All Health" }}</span>
        </RinButton>
      </div>

      <RinCard variant="elevated" padding="md">
        <form class="space-y-3" @submit.prevent="create">
          <div class="grid gap-3 sm:grid-cols-2">
            <RinInput v-model="name" required label="Name" placeholder="Example Blog" />
            <RinInput v-model="siteUrl" type="url" required label="Site URL" placeholder="https://example.com" />
          </div>
          <div class="grid gap-3 sm:grid-cols-2">
            <RinInput v-model="avatarUrl" type="url" required label="Avatar URL" placeholder="https://example.com/avatar.png" />
            <RinInput v-model="rssUrl" type="url" label="RSS URL (optional)" placeholder="https://example.com/rss.xml" />
          </div>
          <RinInput v-model="description" label="Description" placeholder="Independent writer" />
          <div class="flex justify-end">
            <RinButton type="submit" size="sm">
              <Plus class="w-3.5 h-3.5" />
              <span>Add Friend</span>
            </RinButton>
          </div>
        </form>
      </RinCard>

      <p v-if="errorMsg" class="text-xs text-[var(--rin-danger)]">{{ errorMsg }}</p>

      <div v-if="loading" class="text-xs text-[var(--rin-text-muted)]">Loading...</div>
      <RinEmptyState v-else-if="items.length === 0" title="No friend links yet" />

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
                  {{ f.status }}
                </RinBadge>
                <RinBadge :tone="f.healthStatus === 'healthy' ? 'success' : 'muted'">
                  {{ f.healthStatus }}
                </RinBadge>
              </div>
              <p class="text-xs text-[var(--rin-text-muted)] truncate">{{ f.description || f.siteUrl }}</p>
            </div>
            <div class="flex items-center gap-1 shrink-0">
              <RinButton v-if="f.status !== 'approved'" size="sm" variant="ghost" @click="setStatus(f.id, 'approved')">
                <Check class="w-3.5 h-3.5 text-emerald-600" />
              </RinButton>
              <RinButton v-if="f.status !== 'rejected'" size="sm" variant="ghost" @click="setStatus(f.id, 'rejected')">
                <X class="w-3.5 h-3.5 text-amber-600" />
              </RinButton>
              <RinButton size="sm" variant="ghost" @click="remove(f.id)">
                <Trash2 class="w-3.5 h-3.5 text-[var(--rin-danger)]" />
              </RinButton>
            </div>
          </div>
        </RinCard>
      </div>
    </div>
  </AdminShell>
</template>
