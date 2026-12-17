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

const comments = computed(() =>
  ensureSettingsSection(props.form, "comments", { requireApproval: false }),
);
</script>

<template>
  <AdminSectionCard :title="t('admin.comments')">
    <RinCheckbox
      id="s-comments-approval"
      v-model="comments.requireApproval"
      :label="t('adminSettings.commentsRequireApproval')"
    />
  </AdminSectionCard>
</template>
