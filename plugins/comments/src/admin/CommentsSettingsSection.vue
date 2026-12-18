<script setup lang="ts">
import {
  ensureSettingsSection,
  type SettingsFormState,
  useAdminI18n,
} from "@openrin/admin-runtime";
import { AdminSectionCard } from "@openrin/admin-ui";
import { RinCheckbox, RinColumn } from "@openrin/ui";
import { computed } from "vue";

const props = defineProps<{
  form: SettingsFormState;
}>();

const { t } = useAdminI18n();

const comments = computed(() =>
  ensureSettingsSection(props.form, "comments", {
    requireApproval: false,
    notifyOnReply: true,
    notifyOnApproval: true,
  }),
);
</script>

<template>
  <AdminSectionCard :title="t('admin.comments')">
    <RinCheckbox
      id="s-comments-approval"
      v-model="comments.requireApproval"
      :label="t('adminSettings.commentsRequireApproval')"
    />
    <RinColumn :gap="1">
      <RinCheckbox
        id="s-comments-notify-reply"
        v-model="comments.notifyOnReply"
        :label="t('adminSettings.commentsNotifyOnReply')"
      />
      <p class="rin-text rin-comments-setting-hint" data-size="xs" data-tone="muted">
        {{ t("adminSettings.commentsNotifyOnReplyDesc") }}
      </p>
    </RinColumn>
    <RinColumn :gap="1">
      <RinCheckbox
        id="s-comments-notify-approval"
        v-model="comments.notifyOnApproval"
        :label="t('adminSettings.commentsNotifyOnApproval')"
      />
      <p class="rin-text rin-comments-setting-hint" data-size="xs" data-tone="muted">
        {{ t("adminSettings.commentsNotifyOnApprovalDesc") }}
      </p>
    </RinColumn>
  </AdminSectionCard>
</template>

<style scoped lang="less">
.rin-comments-setting-hint {
  margin: 0;
  padding-left: 1.5rem;
  line-height: 1.5;
}
</style>
