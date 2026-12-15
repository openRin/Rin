<script setup lang="ts">
import {
  RinButton,
  RinColumn,
  RinDialog,
  RinFileUpload,
  RinGrid,
  RinInput,
  RinRow,
  toast,
} from "@rin/ui";
import { Upload } from "lucide-vue-next";
import { ref, watch } from "vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { sessionState, setSessionUser } from "../lib/session.ts";

const open = defineModel<boolean>("open", { default: false });

const { t } = useAdminI18n();

const displayName = ref("");
const email = ref("");
const avatarUrl = ref("");
const currentPassword = ref("");
const newPassword = ref("");
const saving = ref(false);
const uploadingAvatar = ref(false);

watch(open, (isOpen) => {
  if (isOpen && sessionState.user) {
    displayName.value = sessionState.user.displayName;
    email.value = sessionState.user.email ?? "";
    avatarUrl.value = sessionState.user.avatarUrl ?? "";
    currentPassword.value = "";
    newPassword.value = "";
  }
});

async function handleAvatarUpload(files: File[]) {
  const file = files[0];
  if (!file) return;
  uploadingAvatar.value = true;
  try {
    const { item } = await apiClient.uploadMedia(file);
    avatarUrl.value = item.url;
    toast.success(t("adminProfile.avatarUploaded"));
  } catch (err) {
    toast.error(err instanceof ApiClientError ? err.message : t("adminMedia.uploadFailed"));
  } finally {
    uploadingAvatar.value = false;
  }
}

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
        <RinRow :gap="4" align="center">
          <span class="rin-avatar" data-size="lg" style="width: 3rem; height: 3rem; flex-shrink: 0;">
            <img v-if="avatarUrl" :src="avatarUrl" :alt="displayName" />
            <span v-else>{{ (displayName || sessionState.user?.username || '?').slice(0, 1).toUpperCase() }}</span>
          </span>
          <RinColumn :gap="2" style="flex: 1 1 0%; min-width: 0;">
            <RinInput
              id="profile-avatar"
              v-model="avatarUrl"
              :label="t('adminProfile.avatarUrl')"
              placeholder="https://... or /blob/..."
            />
            <RinRow :gap="2" align="center">
              <RinFileUpload variant="button" accept="image/*" :loading="uploadingAvatar" @select="handleAvatarUpload">
                <RinButton type="button" variant="secondary" size="sm" :disabled="uploadingAvatar">
                  <Upload :size="14" />
                  <span>{{ uploadingAvatar ? t("adminMedia.uploading") : t("adminProfile.uploadAvatar") }}</span>
                </RinButton>
              </RinFileUpload>
              <RinButton v-if="avatarUrl" type="button" variant="ghost" size="sm" @click="avatarUrl = ''">
                {{ t("adminProfile.clearAvatar") }}
              </RinButton>
            </RinRow>
          </RinColumn>
        </RinRow>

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
