<script setup lang="ts">
import { ROLES, type Role, type UserDTO } from "@rin/contracts";
import {
  RinAlert,
  RinBadge,
  RinButton,
  RinCard,
  RinColumn,
  RinGrid,
  RinInput,
  RinRow,
  RinSelect,
  type RinSelectOption,
} from "@rin/ui";
import { Trash2, UserPlus } from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { sessionState } from "../lib/session.ts";

const { t } = useAdminI18n();
const currentUser = computed(() => sessionState.user);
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
    const listRes = await apiClient.listUsers();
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
  <RinColumn :gap="6">
    <RinAlert v-if="errorMsg" tone="error">{{ errorMsg }}</RinAlert>
    <RinAlert v-if="successMsg" tone="success">{{ successMsg }}</RinAlert>

    <RinCard variant="elevated" padding="md">
      <RinColumn :gap="4">
        <RinRow :gap="2" align="center" as="h2" class="rin-text" data-size="sm" data-weight="semibold">
          <UserPlus width="16" height="16" />
          <span>{{ t("adminUsers.createHeading") }}</span>
        </RinRow>
        <form @submit.prevent="handleCreateUser">
          <RinGrid :cols="4" :gap="3" style="align-items: end;">
            <RinInput id="new-user" v-model="newUsername" :label="t('adminUsers.username')" required />
            <RinInput id="new-display" v-model="newDisplayName" :label="t('adminUsers.displayName')" />
            <RinInput id="new-pass" v-model="newPassword" type="password" :label="t('adminUsers.password')" required />
            <div class="rin-field">
              <label for="new-role" class="rin-field-label">{{ t("adminUsers.role") }}</label>
              <RinRow :gap="2" align="center">
                <div style="flex: 1 1 0%; min-width: 0;">
                  <RinSelect
                    id="new-role"
                    :model-value="newRole"
                    :options="roleOptions"
                    @update:model-value="newRole = $event as Role"
                  />
                </div>
                <RinButton type="submit" size="md" :disabled="creating">{{ t("common.add") }}</RinButton>
              </RinRow>
            </div>
          </RinGrid>
        </form>
      </RinColumn>
    </RinCard>

    <RinCard variant="elevated" padding="none">
      <div v-if="loading" class="admin-loading">{{ t("common.loading") }}</div>
      <div v-else class="admin-divider-list">
        <div
          v-for="u in users"
          :key="u.id"
          class="admin-list-row"
          style="padding: 0.875rem 1.25rem; flex-wrap: wrap;"
        >
          <RinColumn :gap="1">
            <RinRow :gap="2" align="center">
              <span class="rin-text" data-size="sm" data-weight="medium">{{ u.displayName }}</span>
              <span class="rin-text" data-size="xs" data-tone="muted">@{{ u.username }}</span>
              <RinBadge :tone="u.status === 'active' ? 'success' : 'warning'">
                {{ u.status === "active" ? t("adminUsers.status_active") : t("adminUsers.status_disabled") }}
              </RinBadge>
            </RinRow>
            <span class="rin-text" data-size="xs" data-tone="muted">
              {{ u.email || t("adminUsers.noEmail") }} · {{ t("adminUsers.createdAt", { date: u.createdAt.slice(0, 10) }) }}
            </span>
          </RinColumn>

          <RinRow :gap="2" align="center">
            <div class="admin-select-inline">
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
              :disabled="u.id === currentUser?.id"
              :title="t('common.delete')"
              @click="handleDelete(u)"
            >
              <Trash2 width="16" height="16" class="rin-text" data-tone="danger" />
            </RinButton>
          </RinRow>
        </div>
      </div>
    </RinCard>
  </RinColumn>
</template>
