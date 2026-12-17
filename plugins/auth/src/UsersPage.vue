<script setup lang="ts">
import { AdminListState } from "@openrin/admin-sdk";
import type { Role } from "@openrin/contracts";
import {
  RinBadge,
  RinButton,
  RinColumn,
  RinDialog,
  RinDropdownMenu,
  RinGrid,
  RinImage,
  RinImageUpload,
  RinInput,
  RinRow,
  RinSelect,
} from "@openrin/ui";
import { Pencil, UserPlus } from "lucide-vue-next";
import { useUsersPage } from "./use-users-page.ts";

const {
  t,
  uploadAvatar,
  avatarLabels,
  users,
  loading,
  hasLoaded,
  dialogOpen,
  editDialogOpen,
  editDisplayName,
  editEmail,
  editAvatarUrl,
  editPassword,
  savingEdit,
  newUsername,
  newDisplayName,
  newPassword,
  newRole,
  creating,
  roleOptions,
  openEditUser,
  handleSaveEdit,
  handleCreateUser,
  handleRoleChange,
  handleStatusToggle,
  getUserMenuItems,
} = useUsersPage();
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
            <RinButton type="submit" size="sm" :disabled="creating">{{ t("common.add") }}</RinButton>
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
          <RinImageUpload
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

    <AdminListState
      :loading="loading"
      :has-loaded="hasLoaded"
      :empty="users.length === 0"
      :empty-title="t('admin.users')"
      layout="list-card"
      :rows="4"
    >
      <div
        v-for="u in users"
        :key="u.id"
        class="admin-list-row"
        style="padding: 0.875rem 1.25rem; flex-wrap: wrap;"
      >
        <RinRow :gap="3" align="center">
          <span class="rin-avatar" data-size="sm">
            <RinImage v-if="u.avatarUrl" :src="u.avatarUrl" :alt="u.displayName" size="xs" />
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
          <RinButton v-if="u.status !== 'active'" variant="secondary" size="sm" @click="handleStatusToggle(u)">
            {{ t("common.enable") }}
          </RinButton>
          <RinDropdownMenu :items="getUserMenuItems(u)" :aria-label="t('common.moreActions')" />
        </RinRow>
      </div>
    </AdminListState>
  </RinColumn>
</template>
