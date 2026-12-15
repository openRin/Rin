<script setup lang="ts">
import { ROLES, type Role, type UserDTO } from "@rin/contracts";
import { RinBadge, RinButton, RinCard, RinInput, RinSelect, type RinSelectOption } from "@rin/ui";
import { Trash2, UserPlus } from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import AdminShell from "../components/AdminShell.vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { ensureCurrentUser } from "../lib/session.ts";

const { t } = useAdminI18n();
const me = ref<UserDTO | null>(null);
const users = ref<UserDTO[]>([]);
const loading = ref(true);
const errorMsg = ref("");
const successMsg = ref("");

const newUsername = ref("");
const newDisplayName = ref("");
const newPassword = ref("");
const newRole = ref<Role>("author");
const creating = ref(false);

const roleOptions = computed<RinSelectOption[]>(() =>
  ROLES.map((r) => ({
    value: r,
    label: t(`adminUsers.role_${r}`),
  })),
);

async function loadData() {
  loading.value = true;
  errorMsg.value = "";
  try {
    const [currentUser, listRes] = await Promise.all([ensureCurrentUser(), apiClient.listUsers()]);
    me.value = currentUser;
    users.value = listRes.items;
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : t("adminUsers.loadFailed");
  } finally {
    loading.value = false;
  }
}

onMounted(loadData);

async function handleCreateUser() {
  errorMsg.value = "";
  successMsg.value = "";
  creating.value = true;
  try {
    await apiClient.createUser({
      username: newUsername.value,
      displayName: newDisplayName.value || newUsername.value,
      password: newPassword.value,
      role: newRole.value,
    });
    newUsername.value = "";
    newDisplayName.value = "";
    newPassword.value = "";
    successMsg.value = t("adminUsers.userCreated");
    await loadData();
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : t("adminUsers.createFailed");
  } finally {
    creating.value = false;
  }
}

async function handleRoleChange(user: UserDTO, role: Role) {
  errorMsg.value = "";
  successMsg.value = "";
  try {
    await apiClient.updateUser(user.id, { role });
    successMsg.value = t("adminUsers.roleUpdated", { username: user.username });
    await loadData();
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : t("adminUsers.updateFailed");
    await loadData();
  }
}

async function handleStatusToggle(user: UserDTO) {
  errorMsg.value = "";
  successMsg.value = "";
  try {
    const nextStatus = user.status === "active" ? "disabled" : "active";
    await apiClient.updateUser(user.id, { status: nextStatus });
    successMsg.value = t("adminUsers.statusUpdated", { username: user.username });
    await loadData();
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : t("adminUsers.updateFailed");
  }
}

async function handleDelete(user: UserDTO) {
  errorMsg.value = "";
  successMsg.value = "";
  try {
    await apiClient.deleteUser(user.id);
    successMsg.value = t("adminUsers.userDeleted", { username: user.username });
    await loadData();
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : t("adminUsers.deleteFailed");
  }
}
</script>

<template>
  <AdminShell v-if="me" :user="me" :title="t('adminUsers.title')">
    <div class="space-y-6">
      <p v-if="errorMsg" class="rounded-[var(--rin-radius-md)] border border-[var(--rin-danger)]/30 bg-[var(--rin-danger)]/10 px-4 py-2 text-xs text-[var(--rin-danger)]">
        {{ errorMsg }}
      </p>
      <p v-if="successMsg" class="rounded-[var(--rin-radius-md)] border border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-600 dark:text-emerald-400">
        {{ successMsg }}
      </p>

      <RinCard variant="elevated" padding="md">
        <h2 class="text-sm font-semibold mb-4 flex items-center gap-2">
          <UserPlus class="w-4 h-4" />
          <span>{{ t("adminUsers.createHeading") }}</span>
        </h2>
        <form class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 items-end" @submit.prevent="handleCreateUser">
          <RinInput id="new-user" v-model="newUsername" :label="t('adminUsers.username')" required />
          <RinInput id="new-display" v-model="newDisplayName" :label="t('adminUsers.displayName')" />
          <RinInput id="new-pass" v-model="newPassword" type="password" :label="t('adminUsers.password')" required />
          <div class="flex flex-col gap-1.5 min-w-0">
            <label for="new-role" class="text-xs font-medium leading-5 truncate">{{ t("adminUsers.role") }}</label>
            <div class="flex gap-2 items-center">
              <div class="flex-1 min-w-0">
                <RinSelect
                  id="new-role"
                  :model-value="newRole"
                  :options="roleOptions"
                  @update:model-value="newRole = $event as Role"
                />
              </div>
              <RinButton type="submit" size="md" :disabled="creating">{{ t("common.add") }}</RinButton>
            </div>
          </div>
        </form>
      </RinCard>

      <RinCard variant="elevated" padding="none">
        <div v-if="loading" class="p-6 text-xs text-[var(--rin-text-muted)]">{{ t("common.loading") }}</div>
        <div v-else class="divide-y divide-[var(--rin-border)]">
          <div
            v-for="u in users"
            :key="u.id"
            class="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5"
          >
            <div>
              <div class="flex items-center gap-2">
                <span class="text-sm font-medium">{{ u.displayName }}</span>
                <span class="text-xs text-[var(--rin-text-muted)]">@{{ u.username }}</span>
                <RinBadge :tone="u.status === 'active' ? 'success' : 'warning'">
                  {{ u.status === "active" ? t("adminUsers.status_active") : t("adminUsers.status_disabled") }}
                </RinBadge>
              </div>
              <div class="text-xs text-[var(--rin-text-muted)] mt-0.5">
                {{ u.email || t("adminUsers.noEmail") }} · {{ t("adminUsers.createdAt", { date: u.createdAt.slice(0, 10) }) }}
              </div>
            </div>

            <div class="flex items-center gap-2">
              <div class="w-28">
                <RinSelect
                  :model-value="u.role"
                  :options="roleOptions"
                  size="sm"
                  @update:model-value="handleRoleChange(u, $event as Role)"
                />
              </div>
              <RinButton variant="secondary" size="sm" @click="handleStatusToggle(u)">
                {{ u.status === "active" ? t("common.disable") : t("common.enable") }}
              </RinButton>
              <RinButton
                variant="ghost"
                size="sm"
                :disabled="u.id === me.id"
                :title="t('common.delete')"
                @click="handleDelete(u)"
              >
                <Trash2 class="w-4 h-4 text-[var(--rin-danger)]" />
              </RinButton>
            </div>
          </div>
        </div>
      </RinCard>
    </div>
  </AdminShell>
</template>
