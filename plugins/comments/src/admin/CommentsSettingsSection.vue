<script setup lang="ts">
import {
  ensureSettingsSection,
  type SettingsFormState,
  useAdminI18n,
} from "@openrin/admin-runtime";
import { AdminSectionCard } from "@openrin/admin-ui";
import { RinCheckbox, RinColumn, RinInput } from "@openrin/ui";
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
    cooldownSeconds: 20,
    gravatarEnabled: true,
    gravatarBaseUrl: "https://www.gravatar.com/avatar/",
  }),
);

const cooldownText = computed(() => {
  const val = comments.value.cooldownSeconds;
  return val === undefined || val === null ? "" : String(val);
});

function setCooldownSeconds(raw: string) {
  const trimmed = raw.trim();
  if (!trimmed) {
    delete (comments.value as Record<string, unknown>).cooldownSeconds;
    return;
  }
  const n = Number(trimmed);
  if (Number.isFinite(n)) {
    comments.value.cooldownSeconds = Math.min(3600, Math.max(0, Math.floor(n)));
  }
}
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
    <RinColumn :gap="1">
      <RinInput
        id="s-comments-cooldown"
        type="number"
        min="0"
        max="3600"
        placeholder="20"
        :model-value="cooldownText"
        :label="t('adminSettings.commentsCooldownSeconds')"
        @update:model-value="setCooldownSeconds"
      />
      <p class="rin-text rin-comments-field-hint" data-size="xs" data-tone="muted">
        {{ t("adminSettings.commentsCooldownSecondsDesc") }}
      </p>
    </RinColumn>
    <RinColumn :gap="1">
      <RinCheckbox
        id="s-comments-gravatar-enabled"
        v-model="comments.gravatarEnabled"
        :label="t('adminSettings.commentsGravatarEnabled')"
      />
      <p class="rin-text rin-comments-setting-hint" data-size="xs" data-tone="muted">
        {{ t("adminSettings.commentsGravatarEnabledDesc") }}
      </p>
    </RinColumn>
    <RinColumn v-if="comments.gravatarEnabled !== false" :gap="1">
      <RinInput
        id="s-comments-gravatar-base-url"
        v-model="comments.gravatarBaseUrl"
        type="url"
        placeholder="https://www.gravatar.com/avatar/"
        :label="t('adminSettings.commentsGravatarBaseUrl')"
      />
      <p class="rin-text rin-comments-field-hint" data-size="xs" data-tone="muted">
        {{ t("adminSettings.commentsGravatarBaseUrlDesc") }}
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

.rin-comments-field-hint {
  margin: 0;
  line-height: 1.5;
}
</style>
