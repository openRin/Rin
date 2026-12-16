<script setup lang="ts">
import { AdminSectionCard, type SettingsFormState, useAdminI18n } from "@openrin/admin-sdk";
import { RinCheckbox } from "@openrin/ui";

const props = defineProps<{
  form: SettingsFormState;
}>();

const { t } = useAdminI18n();
</script>

<template>
  <AdminSectionCard :title="t('nav.friends')">
    <RinCheckbox
      id="s-friends-auto"
      v-model="props.form.friendsAutoAccept"
      :label="t('adminSettings.friendsAutoAccept')"
    />
  </AdminSectionCard>
</template>
