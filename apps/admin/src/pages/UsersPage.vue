<script setup lang="ts">
import { ROLES, type Role, type UserDTO } from "@rin/contracts";
import { RinBadge, RinButton, RinCard, RinInput } from "@rin/ui";
import { Trash2, UserPlus } from "lucide-vue-next";
import { onMounted, ref } from "vue";
import AdminShell from "../components/AdminShell.vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";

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

async function loadData() {
  loading.value = true;
  errorMsg.value = "";
  try {
    const [meRes, listRes] = await Promise.all([apiClient.getMe(), apiClient.listUsers()]);
    me.value = meRes.user;
    users.value = listRes.items;
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : "Failed to load users";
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
    successMsg.value = "User created.";
    await loadData();
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : "Failed to create user";
  } finally {
    creating.value = false;
  }
}

async function handleRoleChange(user: UserDTO, role: Role) {
  errorMsg.value = "";
  successMsg.value = "";
  try {
    await apiClient.updateUser(user.id, { role });
    successMsg.value = `Updated role for @${user.username}`;
    await loadData();
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : "Failed to update role";
    await loadData();
  }
}

async function handleStatusToggle(user: UserDTO) {
  errorMsg.value = "";
  successMsg.value = "";
  try {
    const nextStatus = user.status === "active" ? "disabled" : "active";
    await apiClient.updateUser(user.id, { status: nextStatus });
    successMsg.value = `Updated status for @${user.username}`;
    await loadData();
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : "Failed to update status";
  }
}

async function handleDelete(user: UserDTO) {
  errorMsg.value = "";
  successMsg.value = "";
  try {
    await apiClient.deleteUser(user.id);
    successMsg.value = `Deleted @${user.username}`;
    await loadData();
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : "Failed to delete user";
  }
}
</script>

<template>
  <AdminShell v-if="me" :user="me" title="Users & Roles">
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
          <span>Create User</span>
        </h2>
        <form class="grid gap-3 sm:grid-cols-4 items-end" @submit.prevent="handleCreateUser">
          <RinInput id="new-user" v-model="newUsername" label="Username" required />
          <RinInput id="new-display" v-model="newDisplayName" label="Display Name" />
          <RinInput id="new-pass" v-model="newPassword" type="password" label="Password (8+)" required />
          <div class="flex flex-col gap-1.5">
            <label for="new-role" class="text-xs font-medium">Role</label>
            <div class="flex gap-2">
              <select
                id="new-role"
                v-model="newRole"
                class="h-9 flex-1 rounded-[var(--rin-radius-md)] border border-[var(--rin-border)] bg-[var(--rin-surface)] px-2 text-sm"
              >
                <option v-for="r in ROLES" :key="r" :value="r">{{ r }}</option>
              </select>
              <RinButton type="submit" size="md" :disabled="creating">Add</RinButton>
            </div>
          </div>
        </form>
      </RinCard>

      <RinCard variant="elevated" padding="none">
        <div v-if="loading" class="p-6 text-xs text-[var(--rin-text-muted)]">Loading...</div>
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
                  {{ u.status }}
                </RinBadge>
              </div>
              <div class="text-xs text-[var(--rin-text-muted)] mt-0.5">
                {{ u.email || "No email" }} · Created {{ u.createdAt.slice(0, 10) }}
              </div>
            </div>

            <div class="flex items-center gap-2">
              <select
                :value="u.role"
                class="h-8 rounded-[var(--rin-radius-md)] border border-[var(--rin-border)] bg-[var(--rin-surface)] px-2 text-xs"
                @change="handleRoleChange(u, ($event.target as HTMLSelectElement).value as Role)"
              >
                <option v-for="r in ROLES" :key="r" :value="r">{{ r }}</option>
              </select>
              <RinButton variant="secondary" size="sm" @click="handleStatusToggle(u)">
                {{ u.status === "active" ? "Disable" : "Enable" }}
              </RinButton>
              <RinButton
                variant="ghost"
                size="sm"
                :disabled="u.id === me.id"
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
