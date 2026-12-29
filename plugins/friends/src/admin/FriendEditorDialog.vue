<script setup lang="ts">
import { useAdminI18n, useAvatarUpload } from "@openrin/admin-runtime";
import type { FriendStatus } from "@openrin/blog-core/contracts";
import {
  RinButton,
  RinColumn,
  RinDialog,
  RinGrid,
  RinImageUpload,
  RinInput,
  RinRow,
  RinSelect,
  RinTextarea,
} from "@openrin/ui";
import { Check, Plus } from "lucide-vue-next";
import { computed } from "vue";
import type { FriendFormState } from "./use-friends-page.ts";

const props = defineProps<{
  open: boolean;
  editingFriendId: number | null;
  saving: boolean;
  form: FriendFormState;
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  submit: [];
}>();

const { t } = useAdminI18n();
const { uploadAvatar, avatarLabels } = useAvatarUpload();

const friendStatusOptions = computed(() => [
  { value: "pending", label: t("adminFriends.statusPending") },
  { value: "approved", label: t("adminFriends.statusApproved") },
  { value: "rejected", label: t("adminFriends.statusRejected") },
]);
</script>

<template>
  <RinDialog
    :open="props.open"
    :title="
      props.editingFriendId !== null ? t('adminFriends.editHeading') : t('adminFriends.addHeading')
    "
    size="md"
    @update:open="emit('update:open', $event)"
  >
    <!-- novalidate lets root-relative avatar URLs (e.g. /avatar.png, /blob/...) pass @openrin/ui RinImageUpload's inner type="url" input; server schema validates all fields. -->
    <form novalidate @submit.prevent="emit('submit')">
      <RinColumn :gap="3">
        <RinGrid :cols="2" :gap="3">
          <RinInput
            v-model="props.form.name"
            required
            :label="t('adminFriends.name')"
            placeholder="Example Blog"
          />
          <RinInput
            v-model="props.form.siteUrl"
            type="url"
            required
            :label="t('adminFriends.siteUrl')"
            placeholder="https://example.com"
          />
        </RinGrid>
        <RinImageUpload
          v-model="props.form.avatarUrl"
          :upload-fn="uploadAvatar"
          :label="t('adminFriends.avatarUrl')"
          :labels="avatarLabels"
          placeholder="https://example.com/avatar.png"
          shape="circle"
        />
        <RinGrid :cols="props.editingFriendId !== null ? 2 : 1" :gap="3">
          <RinInput
            v-model="props.form.rssUrl"
            type="url"
            :label="t('adminFriends.rssUrl')"
            placeholder="https://example.com/feed.xml"
          />
          <RinSelect
            v-if="props.editingFriendId !== null"
            :model-value="props.form.status"
            :label="t('adminFriends.status')"
            :options="friendStatusOptions"
            @update:model-value="props.form.status = $event as FriendStatus"
          />
        </RinGrid>
        <RinTextarea
          v-model="props.form.description"
          :rows="2"
          :label="t('adminFriends.description')"
        />
        <RinRow :gap="2" justify="end">
          <RinButton
            type="button"
            variant="secondary"
            size="sm"
            :disabled="props.saving"
            @click="emit('update:open', false)"
          >
            {{ t("common.cancel") }}
          </RinButton>
          <RinButton type="submit" size="sm" :disabled="props.saving">
            <Check v-if="props.editingFriendId !== null" :size="14" />
            <Plus v-else :size="14" />
            <span>{{
              props.saving
                ? t("common.saving")
                : props.editingFriendId !== null
                  ? t("common.save")
                  : t("adminFriends.addButton")
            }}</span>
          </RinButton>
        </RinRow>
      </RinColumn>
    </form>
  </RinDialog>
</template>
