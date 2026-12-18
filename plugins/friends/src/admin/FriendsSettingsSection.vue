<script setup lang="ts">
import {
  ensureSettingsSection,
  type SettingsFormState,
  useAdminI18n,
} from "@openrin/admin-runtime";
import { AdminSectionCard } from "@openrin/admin-ui";
import { RinCheckbox } from "@openrin/ui";
import { computed } from "vue";

const props = defineProps<{
  form: SettingsFormState;
}>();

const { t } = useAdminI18n();

const friends = computed(() =>
  ensureSettingsSection(props.form, "friends", { autoAccept: false, noticeMd: "" }),
);
</script>

<template>
  <AdminSectionCard :title="t('admin.friends')">
    <RinCheckbox
      id="s-friends-auto"
      v-model="friends.autoAccept"
      :label="t('adminSettings.friendsAutoAccept')"
    />
  </AdminSectionCard>
</template>
