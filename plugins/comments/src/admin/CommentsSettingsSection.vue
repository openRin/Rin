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
    imagesEnabled: false,
    imageMaxCount: 2,
    imageMaxSizeKb: 200,
    imagesRequireApproval: true,
  }),
);

function setDraftInt(key: "cooldownSeconds" | "imageMaxCount" | "imageMaxSizeKb", raw: string) {
  const trimmed = raw.trim();
  if (!trimmed) {
    delete (comments.value as Record<string, unknown>)[key];
    return;
  }
  const n = Number(trimmed);
  if (Number.isFinite(n)) comments.value[key] = Math.floor(n);
}

function clampField(
  key: "cooldownSeconds" | "imageMaxCount" | "imageMaxSizeKb",
  min: number,
  max: number,
) {
  const val = comments.value[key];
  if (typeof val === "number" && Number.isFinite(val)) {
    comments.value[key] = Math.min(max, Math.max(min, Math.floor(val)));
  }
}

const numberText = (val: unknown) => (val === undefined || val === null ? "" : String(val));
const rateLimiterBound = computed(
  () => (comments.value as Record<string, unknown>).rateLimiterBound,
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
    <RinColumn :gap="1">
      <RinInput
        id="s-comments-cooldown"
        type="number"
        min="0"
        max="3600"
        placeholder="20"
        :model-value="numberText(comments.cooldownSeconds)"
        :label="t('adminSettings.commentsCooldownSeconds')"
        @update:model-value="setDraftInt('cooldownSeconds', $event)"
        @blur="clampField('cooldownSeconds', 0, 3600)"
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
    <RinColumn :gap="1">
      <RinCheckbox
        id="s-comments-images-enabled"
        v-model="comments.imagesEnabled"
        :label="t('adminSettings.commentsImagesEnabled')"
      />
      <p class="rin-text rin-comments-setting-hint" data-size="xs" data-tone="muted">
        {{ t("adminSettings.commentsImagesEnabledDesc") }}
      </p>
    </RinColumn>
    <template v-if="comments.imagesEnabled === true">
      <RinColumn :gap="1" class="rin-comments-nested-settings">
        <RinCheckbox
          id="s-comments-images-approval"
          v-model="comments.imagesRequireApproval"
          :label="t('adminSettings.commentsImagesRequireApproval')"
        />
        <p class="rin-text rin-comments-setting-hint" data-size="xs" data-tone="muted">
          {{ t("adminSettings.commentsImagesRequireApprovalDesc") }}
        </p>
      </RinColumn>
      <RinColumn :gap="1" class="rin-comments-nested-settings">
        <RinInput
          id="s-comments-image-max-count"
          type="number"
          min="1"
          max="4"
          placeholder="2"
          :model-value="numberText(comments.imageMaxCount)"
          :label="t('adminSettings.commentsImageMaxCount')"
          @update:model-value="setDraftInt('imageMaxCount', $event)"
          @blur="clampField('imageMaxCount', 1, 4)"
        />
        <p class="rin-text rin-comments-field-hint" data-size="xs" data-tone="muted">
          {{ t("adminSettings.commentsImageMaxCountDesc") }}
        </p>
      </RinColumn>
      <RinColumn :gap="1" class="rin-comments-nested-settings">
        <RinInput
          id="s-comments-image-max-size-kb"
          type="number"
          min="32"
          max="512"
          placeholder="200"
          :model-value="numberText(comments.imageMaxSizeKb)"
          :label="t('adminSettings.commentsImageMaxSizeKb')"
          @update:model-value="setDraftInt('imageMaxSizeKb', $event)"
          @blur="clampField('imageMaxSizeKb', 32, 512)"
        />
        <p class="rin-text rin-comments-field-hint" data-size="xs" data-tone="muted">
          {{ t("adminSettings.commentsImageMaxSizeKbDesc") }}
        </p>
      </RinColumn>
      <RinColumn v-if="rateLimiterBound === false" :gap="2" class="rin-comments-nested-settings">
        <div class="rin-comments-limiter-notice">
          <p class="rin-text" data-size="xs" data-weight="semibold" style="margin: 0;">
            {{ t("adminSettings.commentsRateLimiterMissingTitle") }}
          </p>
          <p class="rin-text" data-size="xs" data-tone="muted" style="margin: 0.25rem 0 0; line-height: 1.5;">
            {{ t("adminSettings.commentsRateLimiterMissingDesc") }}
          </p>
          <pre class="rin-comments-limiter-code"><code>"ratelimits": [
  {
    "name": "RATE_LIMITER",
    "namespace_id": "1001",
    "simple": { "limit": 60, "period": 60 }
  }
]</code></pre>
        </div>
      </RinColumn>
    </template>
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

.rin-comments-nested-settings {
  padding-left: 1.5rem;
}

.rin-comments-limiter-notice {
  padding: 0.75rem 0.875rem;
  border: 1px solid var(--rin-border);
  border-radius: var(--rin-radius-md);
  background: var(--rin-surface);
}

.rin-comments-limiter-code {
  margin: 0.5rem 0 0;
  padding: 0.5rem 0.625rem;
  border: 1px solid var(--rin-border);
  border-radius: var(--rin-radius-sm);
  background: var(--rin-surface-muted);
  color: var(--rin-text);
  font-size: 0.75rem;
  line-height: 1.45;
  overflow-x: auto;
}
</style>
