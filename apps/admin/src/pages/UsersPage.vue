<script setup lang="ts">
import { ROLES, type Role, type UserDTO } from "@openrin/contracts";
import {
  confirmDialog,
  RinAvatarUpload,
  RinBadge,
  RinButton,
  RinCard,
  RinColumn,
  RinDialog,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinGrid,
  RinInput,
  RinRow,
  RinSelect,
  type RinSelectOption,
  toast,
} from "@openrin/ui";
import { Ban, Pencil, Trash2, UserPlus } from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAvatarUpload } from "../lib/avatar-upload.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { sessionState, setSessionUser } from "../lib/session.ts";

const { t } = useAdminI18n();
const { uploadAvatar, avatarLabels } = useAvatarUpload();
const currentUser = computed(() => sessionState.user);
const users = ref<UserDTO[]>([]);
const loading = ref(true);
const hasLoaded = ref(false);
const dialogOpen = ref(false);
const editDialogOpen = ref(false);
const editingUser = ref<UserDTO | null>(null);
const editDisplayName = ref("");
const editEmail = ref("");
const editAvatarUrl = ref("");
const editPassword = ref("");
const savingEdit = ref(false);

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

const cachedUsers = apiClient.peekUsers();
if (cachedUsers) {
  users.value = cachedUsers.items;
  loading.value = false;
  hasLoaded.value = true;
}

async function loadData() {
  loading.value = true;
  try {
    const listRes = await apiClient.listUsers();
    users.value = listRes.items;
    hasLoaded.value = true;
  } catch (err) {
    toast.error(err instanceof ApiClientError ? err.message : t("adminUsers.loadFailed"));
  } finally {
    loading.value = false;
  }
}

onMounted(loadData);

function openEditUser(user: UserDTO) {
  editingUser.value = user;
  editDisplayName.value = user.displayName;
  editEmail.value = user.email ?? "";
  editAvatarUrl.value = user.avatarUrl ?? "";
  editPassword.value = "";
  editDialogOpen.value = true;
}

async function handleSaveEdit() {
  if (!editingUser.value || savingEdit.value) return;
  savingEdit.value = true;
  try {
    const res = await apiClient.updateUser(editingUser.value.id, {
      displayName: editDisplayName.value.trim(),
      email: editEmail.value.trim() || null,
      avatarUrl: editAvatarUrl.value.trim() || null,
      password: editPassword.value || undefined,
    });
    if (currentUser.value?.id === res.user.id) {
      setSessionUser(res.user);
    }
    const idx = users.value.findIndex((item) => item.id === res.user.id);
    if (idx !== -1) {
      users.value[idx] = res.user;
    }
    editDialogOpen.value = false;
    toast.success(t("adminUsers.userUpdated", { username: res.user.username }));
  } catch (err) {
    toast.error(err instanceof ApiClientError ? err.message : t("adminUsers.updateFailed"));
  } finally {
    savingEdit.value = false;
  }
}

async function handleCreateUser() {
  if (creating.value) return;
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
    dialogOpen.value = false;
    toast.success(t("adminUsers.userCreated"));
    await loadData();
  } catch (err) {
    toast.error(err instanceof ApiClientError ? err.message : t("adminUsers.createFailed"));
  } finally {
    creating.value = false;
  }
}

async function handleRoleChange(user: UserDTO, role: Role) {
  const idx = users.value.findIndex((item) => item.id === user.id);
  const prev = idx !== -1 ? users.value[idx] : null;
  if (idx !== -1 && prev) {
    users.value[idx] = { ...prev, role };
  }
  try {
    await apiClient.updateUser(user.id, { role });
    toast.success(t("adminUsers.roleUpdated", { username: user.username }));
  } catch (err) {
    if (idx !== -1 && prev && users.value[idx]?.id === user.id) {
      users.value[idx] = prev;
    }
    toast.error(err instanceof ApiClientError ? err.message : t("adminUsers.updateFailed"));
  }
}

async function handleStatusToggle(user: UserDTO) {
  const idx = users.value.findIndex((item) => item.id === user.id);
  const prev = idx !== -1 ? users.value[idx] : null;
  const nextStatus = user.status === "active" ? "disabled" : "active";
  if (idx !== -1 && prev) {
    users.value[idx] = { ...prev, status: nextStatus };
  }
  try {
    await apiClient.updateUser(user.id, { status: nextStatus });
    toast.success(t("adminUsers.statusUpdated", { username: user.username }));
  } catch (err) {
    if (idx !== -1 && prev && users.value[idx]?.id === user.id) {
      users.value[idx] = prev;
    }
    toast.error(err instanceof ApiClientError ? err.message : t("adminUsers.updateFailed"));
  }
}

async function handleDelete(user: UserDTO) {
  const idx = users.value.findIndex((item) => item.id === user.id);
  if (idx === -1) return;
  const removed = users.value[idx];
  if (!removed) return;
  users.value.splice(idx, 1);
  try {
    await apiClient.deleteUser(user.id);
    toast.success(t("adminUsers.userDeleted", { username: user.username }));
  } catch (err) {
    if (!users.value.some((item) => item.id === removed.id)) {
      users.value.splice(Math.min(idx, users.value.length), 0, removed);
    }
    toast.error(err instanceof ApiClientError ? err.message : t("adminUsers.deleteFailed"));
  }
}

async function confirmDisable(user: UserDTO) {
  const ok = await confirmDialog({
    title: t("adminConfirm.disableUserTitle"),
    description: t("adminConfirm.disableUserDesc", { username: user.username }),
    confirmLabel: t("common.disable"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (ok) {
    await handleStatusToggle(user);
  }
}

async function confirmDelete(user: UserDTO) {
  const ok = await confirmDialog({
    title: t("adminConfirm.deleteUserTitle"),
    description: t("adminConfirm.deleteUserDesc", { username: user.username }),
    confirmLabel: t("common.delete"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (ok) {
    await handleDelete(user);
  }
}

function getUserMenuItems(user: UserDTO): RinDropdownMenuItem[] {
  const isSelf = user.id === currentUser.value?.id;
  const menu: RinDropdownMenuItem[] = [
    {
      id: "edit",
      label: t("common.edit"),
      icon: Pencil,
      onSelect: () => {
        openEditUser(user);
      },
    },
  ];
  if (user.status === "active") {
    menu.push({
      id: "disable",
      label: t("common.disable"),
      icon: Ban,
      tone: "danger",
      disabled: isSelf,
      onSelect: () => {
        void confirmDisable(user);
      },
    });
  }
  menu.push({
    id: "delete",
    label: t("common.delete"),
    icon: Trash2,
    tone: "danger",
    disabled: isSelf,
    onSelect: () => {
      void confirmDelete(user);
    },
  });
  return menu;
}
</script>

<template>
  <RinColumn :gap="6">
    <RinRow justify="end">
      <RinButton size="sm" @click="dialogOpen = true">
        <UserPlus :size="14" />
        <span>{{ t("adminUsers.createHeading") }}</span>
      </RinButton>
    </RinRow>

    <RinDialog v-model:open="dialogOpen" :title="t('adminUsers.createHeading')" size="md">
      <form @submit.prevent="handleCreateUser">
        <RinColumn :gap="3">
          <RinGrid :cols="2" :gap="3">
            <RinInput id="new-user" v-model="newUsername" :label="t('adminUsers.username')" required />
            <RinInput id="new-display" v-model="newDisplayName" :label="t('adminUsers.displayName')" />
          </RinGrid>
          <RinGrid :cols="2" :gap="3">
            <RinInput id="new-pass" v-model="newPassword" type="password" :label="t('adminUsers.password')" required />
            <div class="rin-field">
              <label for="new-role" class="rin-field-label">{{ t("adminUsers.role") }}</label>
              <RinSelect
                id="new-role"
                :model-value="newRole"
                :options="roleOptions"
                @update:model-value="newRole = $event as Role"
              />
            </div>
          </RinGrid>
          <RinRow :gap="2" justify="end">
            <RinButton type="button" variant="secondary" size="sm" @click="dialogOpen = false">
              {{ t("common.cancel") }}
            </RinButton>
            <RinButton type="submit" size="sm" :disabled="creating">
              {{ t("common.add") }}
            </RinButton>
          </RinRow>
        </RinColumn>
      </form>
    </RinDialog>

    <RinDialog v-model:open="editDialogOpen" :title="t('adminUsers.editHeading')" size="md">
      <form @submit.prevent="handleSaveEdit">
        <RinColumn :gap="3">
          <RinGrid :cols="2" :gap="3">
            <RinInput id="edit-display" v-model="editDisplayName" :label="t('adminUsers.displayName')" required />
            <RinInput id="edit-email" v-model="editEmail" type="email" :label="t('adminProfile.email')" />
          </RinGrid>
          <RinAvatarUpload
            v-model="editAvatarUrl"
            :upload-fn="uploadAvatar"
            :label="t('adminProfile.avatarUrl')"
            :labels="avatarLabels"
            shape="circle"
          />
          <RinInput id="edit-pass" v-model="editPassword" type="password" :label="t('adminProfile.newPassword')" />
          <RinRow :gap="2" justify="end">
            <RinButton type="button" variant="secondary" size="sm" @click="editDialogOpen = false">
              {{ t("common.cancel") }}
            </RinButton>
            <RinButton type="submit" size="sm" :disabled="savingEdit">
              {{ savingEdit ? t("common.saving") : t("common.save") }}
            </RinButton>
          </RinRow>
        </RinColumn>
      </form>
    </RinDialog>

    <RinCard variant="elevated" padding="none" :class="{ 'admin-list-refreshing': loading && hasLoaded }">
      <div v-if="loading && !hasLoaded" class="admin-loading">{{ t("common.loading") }}</div>
      <div v-else class="admin-divider-list">
        <div
          v-for="u in users"
          :key="u.id"
          class="admin-list-row"
          style="padding: 0.875rem 1.25rem; flex-wrap: wrap;"
        >
          <RinRow :gap="3" align="center">
            <span class="rin-avatar" data-size="sm">
              <img v-if="u.avatarUrl" :src="u.avatarUrl" :alt="u.displayName" />
              <span v-else>{{ (u.displayName || u.username).slice(0, 1).toUpperCase() }}</span>
            </span>
            <RinColumn :gap="1">
              <RinRow :gap="2" align="center" wrap>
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
          </RinRow>

          <RinRow :gap="2" align="center" wrap>
            <div class="admin-select-inline">
              <RinSelect
                :model-value="u.role"
                :options="roleOptions"
                size="sm"
                @update:model-value="handleRoleChange(u, $event as Role)"
              />
            </div>
            <RinButton variant="ghost" size="sm" :title="t('common.edit')" @click="openEditUser(u)">
              <Pencil :size="15" />
            </RinButton>
            <RinButton
              v-if="u.status !== 'active'"
              variant="secondary"
              size="sm"
              @click="handleStatusToggle(u)"
            >
              {{ t("common.enable") }}
            </RinButton>
            <RinDropdownMenu :items="getUserMenuItems(u)" :aria-label="t('common.moreActions')" />
          </RinRow>
        </div>
      </div>
    </RinCard>
  </RinColumn>
</template>
