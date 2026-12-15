<script setup lang="ts">
import type { FriendDTO, SupportedLocale } from "@rin/contracts";
import { createTranslator } from "@rin/i18n";
import {
  RinAvatarUpload,
  type RinAvatarUploadLabels,
  RinButton,
  RinColumn,
  RinDialog,
  RinGrid,
  RinInput,
  RinRow,
  RinTurnstile,
  toast,
} from "@rin/ui";
import { computed, onBeforeUnmount, ref, watch } from "vue";

const props = defineProps<{
  locale: SupportedLocale;
  turnstileSiteKey?: string;
}>();

const t = createTranslator(props.locale);
const open = ref(false);
const submitting = ref(false);

const name = ref("");
const siteUrl = ref("");
const avatarUrl = ref("");
const description = ref("");
const turnstileToken = ref("");
const turnstileResetKey = ref(0);
const pendingAvatarFile = ref<File | null>(null);
let stagedPreviewUrl = "";

const avatarLabels = computed<Partial<RinAvatarUploadLabels>>(() => ({
  chooseFile: t("adminAvatar.chooseFile"),
  downloadFromUrl: t("adminAvatar.downloadFromUrl"),
  downloading: t("adminAvatar.downloading"),
  clear: t("adminAvatar.clear"),
  dropHint: t("adminAvatar.dropHint"),
  cropTitle: t("adminAvatar.cropTitle"),
  zoom: t("adminAvatar.zoom"),
  confirmUpload: t("adminAvatar.confirmUpload"),
  uploading: t("adminAvatar.uploading"),
  cancel: t("common.cancel"),
  invalidType: t("adminAvatar.invalidType"),
  fileTooLarge: t("adminAvatar.fileTooLarge"),
  invalidUrl: t("adminAvatar.invalidUrl"),
  corsError: t("adminAvatar.corsError"),
  uploadFailed: t("adminAvatar.uploadFailed"),
  uploaded: t("friends.avatarStaged"),
}));

function clearStagedAvatar() {
  if (stagedPreviewUrl) {
    URL.revokeObjectURL(stagedPreviewUrl);
    stagedPreviewUrl = "";
  }
  pendingAvatarFile.value = null;
}

async function stageAvatarFile(file: File): Promise<string> {
  clearStagedAvatar();
  pendingAvatarFile.value = file;
  stagedPreviewUrl = URL.createObjectURL(file);
  return stagedPreviewUrl;
}

function handleAvatarUpdate(value: string) {
  if (value !== stagedPreviewUrl) {
    clearStagedAvatar();
  }
  avatarUrl.value = value;
}

watch(open, (isOpen) => {
  if (!isOpen) {
    clearStagedAvatar();
  }
});

onBeforeUnmount(() => {
  clearStagedAvatar();
});

async function submitApplication() {
  if (props.turnstileSiteKey && !turnstileToken.value) {
    toast.error(t("friends.turnstileRequired"));
    return;
  }

  const fileToUpload = pendingAvatarFile.value;
  if (!fileToUpload && !avatarUrl.value.trim()) {
    toast.error(t("friends.avatarUrlLabel"));
    return;
  }

  submitting.value = true;
  try {
    let res: Response;
    if (fileToUpload) {
      const form = new FormData();
      form.append("name", name.value.trim());
      form.append("siteUrl", siteUrl.value.trim());
      form.append("description", description.value.trim());
      form.append("turnstileToken", turnstileToken.value);
      form.append("avatarFile", fileToUpload);
      res = await fetch("/api/v1/friends/apply", {
        method: "POST",
        headers: {
          "Accept-Language": props.locale,
          "X-Rin-Locale": props.locale,
        },
        credentials: "include",
        body: form,
      });
    } else {
      res = await fetch("/api/v1/friends/apply", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept-Language": props.locale,
          "X-Rin-Locale": props.locale,
        },
        credentials: "include",
        body: JSON.stringify({
          name: name.value.trim(),
          siteUrl: siteUrl.value.trim(),
          avatarUrl: avatarUrl.value.trim(),
          description: description.value.trim(),
          turnstileToken: turnstileToken.value,
        }),
      });
    }
    const data = (await res.json()) as { friend?: FriendDTO; error?: { message?: string } };
    if (!res.ok) {
      toast.error(data.error?.message ?? t("common.error"));
      turnstileResetKey.value += 1;
      return;
    }
    name.value = "";
    siteUrl.value = "";
    avatarUrl.value = "";
    description.value = "";
    clearStagedAvatar();
    turnstileResetKey.value += 1;
    open.value = false;
    toast.success(
      data.friend?.status === "approved" ? t("friends.applyApproved") : t("friends.applySuccess"),
    );
  } catch (err) {
    toast.error(err instanceof Error ? err.message : t("common.error"));
    turnstileResetKey.value += 1;
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <span class="rin-friend-apply">
    <RinButton variant="secondary" size="sm" @click="open = true">
      {{ t("friends.applyToggle") }}
    </RinButton>

    <RinDialog v-model:open="open" :title="t('friends.applyTitle')" size="md">
      <form @submit.prevent="submitApplication">
        <RinColumn :gap="3">
          <RinGrid :cols="2" :gap="3">
            <RinInput v-model="name" required :placeholder="t('friends.nameLabel')" />
            <RinInput v-model="siteUrl" type="url" required :placeholder="t('friends.siteUrlLabel')" />
          </RinGrid>
          <RinAvatarUpload
            :model-value="avatarUrl"
            :upload-fn="stageAvatarFile"
            :label="t('friends.avatarUrlLabel')"
            :labels="avatarLabels"
            :placeholder="t('friends.avatarUrlLabel')"
            shape="circle"
            @update:model-value="handleAvatarUpdate"
          />
          <RinInput v-model="description" :placeholder="t('friends.descLabel')" />

          <RinTurnstile
            v-if="turnstileSiteKey"
            v-model="turnstileToken"
            :site-key="turnstileSiteKey"
            :reset-key="turnstileResetKey"
          />

          <RinRow :gap="2" justify="end">
            <RinButton type="button" variant="secondary" size="sm" @click="open = false">
              {{ t("common.cancel") }}
            </RinButton>
            <RinButton type="submit" size="sm" :disabled="submitting">
              {{ t("friends.submitApply") }}
            </RinButton>
          </RinRow>
        </RinColumn>
      </form>
    </RinDialog>
  </span>
</template>
