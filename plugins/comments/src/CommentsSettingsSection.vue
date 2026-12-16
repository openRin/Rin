<script setup lang="ts">
import { AdminSectionCard, type SettingsFormState, useAdminI18n } from "@openrin/admin-sdk";
import { RinCheckbox } from "@openrin/ui";

const props = defineProps<{
  form: SettingsFormState;
}>();

const { t } = useAdminI18n();
</script>

<template>
  <AdminSectionCard :title="t('admin.comments')">
    <RinCheckbox
      id="s-comments-approval"
      v-model="props.form.commentsRequireApproval"
      :label="t('adminSettings.commentsRequireApproval')"
    />
  </AdminSectionCard>
</template>
