<script setup lang="ts">
import {
  RinAvatarUpload,
  RinButton,
  RinColumn,
  RinDialog,
  RinGrid,
  RinInput,
  RinRow,
  toast,
} from "@openrin/ui";
import { ref, watch } from "vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAvatarUpload } from "../lib/avatar-upload.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { sessionState, setSessionUser } from "../lib/session.ts";

const open = defineModel<boolean>("open", { default: false });

const { t } = useAdminI18n();
const { uploadAvatar, avatarLabels } = useAvatarUpload();

const displayName = ref("");
const email = ref("");
const avatarUrl = ref("");
const currentPassword = ref("");
const newPassword = ref("");
const saving = ref(false);

watch(open, (isOpen) => {
  if (isOpen && sessionState.user) {
    displayName.value = sessionState.user.displayName;
    email.value = sessionState.user.email ?? "";
    avatarUrl.value = sessionState.user.avatarUrl ?? "";
    currentPassword.value = "";
    newPassword.value = "";
  }
});

async function handleSave() {
  saving.value = true;
  try {
    const res = await apiClient.updateProfile({
      displayName: displayName.value.trim(),
      email: email.value.trim() || null,
      avatarUrl: avatarUrl.value.trim() || null,
      currentPassword: newPassword.value ? currentPassword.value : undefined,
      newPassword: newPassword.value || undefined,
    });
    setSessionUser(res.user);
    open.value = false;
    toast.success(t("adminProfile.saved"));
  } catch (err) {
    toast.error(err instanceof ApiClientError ? err.message : t("adminProfile.saveFailed"));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <RinDialog v-model:open="open" :title="t('adminProfile.title')" size="md">
    <form @submit.prevent="handleSave">
      <RinColumn :gap="4">
        <RinAvatarUpload
          v-model="avatarUrl"
          :upload-fn="uploadAvatar"
          :label="t('adminProfile.avatarUrl')"
          :labels="avatarLabels"
          placeholder="https://... or /blob/..."
          shape="circle"
        />

        <RinGrid :cols="2" :gap="3">
          <RinInput
            id="profile-display-name"
            v-model="displayName"
            :label="t('adminUsers.displayName')"
            required
          />
          <RinInput
            id="profile-email"
            v-model="email"
            type="email"
            :label="t('adminProfile.email')"
            placeholder="name@example.com"
          />
        </RinGrid>

        <RinGrid :cols="2" :gap="3">
          <RinInput
            id="profile-curr-pass"
            v-model="currentPassword"
            type="password"
            :label="t('adminProfile.currentPassword')"
            autocomplete="current-password"
          />
          <RinInput
            id="profile-new-pass"
            v-model="newPassword"
            type="password"
            :label="t('adminProfile.newPassword')"
            autocomplete="new-password"
          />
        </RinGrid>

        <RinRow :gap="2" justify="end">
          <RinButton type="button" variant="secondary" size="sm" @click="open = false">
            {{ t("common.cancel") }}
          </RinButton>
          <RinButton type="submit" size="sm" :disabled="saving">
            {{ saving ? t("common.saving") : t("common.save") }}
          </RinButton>
        </RinRow>
      </RinColumn>
    </form>
  </RinDialog>
</template>
