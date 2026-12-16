<script setup lang="ts">
import { DEFAULT_WORKERS_AI_MODEL, type MirrorStatusDTO } from "@openrin/contracts";
import {
  RinBadge,
  RinButton,
  RinCard,
  RinCheckbox,
  RinColumn,
  RinGrid,
  RinInput,
  RinRow,
  RinSpinner,
} from "@openrin/ui";
import { computed } from "vue";
import { useAdminI18n } from "../../lib/i18n.ts";
import type { SettingsFormState } from "./settings-form.ts";

const props = defineProps<{
  form: SettingsFormState;
  mirrorStatus?: MirrorStatusDTO | null;
  syncingMirror?: boolean;
}>();

const emit = defineEmits<{
  syncMirror: [];
}>();

const { t } = useAdminI18n();

const mirrorJob = computed(() => props.mirrorStatus?.job ?? null);
const mirrorTotal = computed(() => mirrorJob.value?.total ?? 0);
const mirrorCompleted = computed(() => mirrorJob.value?.completed ?? 0);
const mirrorPercent = computed(() =>
  mirrorTotal.value > 0
    ? Math.min(100, Math.round((mirrorCompleted.value / mirrorTotal.value) * 100))
    : 0,
);
</script>

<template>
  <RinCard v-if="props.mirrorStatus?.bound && props.mirrorStatus.initialized" variant="elevated" padding="md">
    <RinColumn :gap="3">
      <RinRow align="center" justify="between" :gap="3" wrap>
        <RinRow align="center" :gap="2" wrap>
          <h2 class="rin-text" data-size="sm" data-weight="semibold">
            {{ t("adminSettings.mirrorSection") }}
          </h2>
          <RinBadge tone="success">
            {{
              t("adminSettings.r2Bound", {
                name: props.mirrorStatus.bindingName ?? "SITE_BUCKET",
              })
            }}
          </RinBadge>
          <RinBadge :tone="props.mirrorStatus.initialized ? 'success' : 'warning'">
            {{
              props.mirrorStatus.initialized
                ? t("adminSettings.mirrorSyncedPages", { count: props.mirrorStatus.pageCount })
                : t("adminSettings.mirrorNotInitialized")
            }}
          </RinBadge>
        </RinRow>
        <RinButton
          type="button"
          size="sm"
          :variant="props.mirrorStatus.initialized ? 'secondary' : 'primary'"
          :disabled="props.syncingMirror"
          @click="emit('syncMirror')"
        >
          {{
            props.syncingMirror
              ? t("adminSettings.mirrorSyncing")
              : props.mirrorStatus.initialized
                ? t("adminSettings.mirrorRebuild")
                : t("adminSettings.mirrorSyncNow")
          }}
        </RinButton>
      </RinRow>
      <p class="rin-text" data-size="xs" data-tone="muted" style="line-height: 1.6;">
        {{ t("adminSettings.mirrorSectionDesc") }}
      </p>
      <RinRow v-if="props.mirrorStatus.siteOrigin" :gap="2" align="center">
        <code class="admin-migration-code">{{ props.mirrorStatus.siteOrigin }}</code>
      </RinRow>
      <RinColumn v-if="props.syncingMirror" :gap="2" class="admin-mirror-progress">
        <RinRow align="center" :gap="2">
          <RinSpinner size="sm" />
          <span class="rin-text" data-size="xs" data-weight="medium">
            {{
              mirrorTotal > 0
                ? t("adminSettings.mirrorProgressRunning", {
                    completed: mirrorCompleted,
                    total: mirrorTotal,
                    percent: mirrorPercent,
                  })
                : t("adminSettings.mirrorProgressPreparing")
            }}
          </span>
        </RinRow>
        <div class="admin-render-progress-track">
          <div
            class="admin-render-progress-bar"
            :data-indeterminate="mirrorTotal === 0 ? 'true' : undefined"
            :style="mirrorTotal > 0 ? { width: `${mirrorPercent}%` } : undefined"
          />
        </div>
        <p class="rin-text" data-size="xs" data-tone="muted">
          {{ t("adminSettings.mirrorBackgroundHint") }}
        </p>
      </RinColumn>
    </RinColumn>
  </RinCard>

  <RinCard variant="elevated" padding="md">
    <RinColumn :gap="4">
      <RinRow align="center" justify="between" wrap>
        <h2 class="rin-text" data-size="sm" data-weight="semibold">
          {{ t("adminSettings.s3Section") }}
        </h2>
        <RinRow :gap="2">
          <RinBadge :tone="props.form.r2Bound ? 'success' : 'muted'">
            {{
              props.form.r2Bound
                ? t("adminSettings.r2Bound", { name: props.form.r2BindingName ?? "R2" })
                : t("adminSettings.r2NotBound")
            }}
          </RinBadge>
          <RinBadge v-if="props.form.hasS3Secret" tone="success">
            {{ t("adminSettings.secretSet") }}
          </RinBadge>
        </RinRow>
      </RinRow>
      <p class="rin-text" data-size="xs" data-tone="muted" style="line-height: 1.6;">
        {{ t("adminSettings.r2Hint") }}
      </p>
      <RinGrid :cols="2" :gap="3">
        <RinInput id="s3-ep" v-model="props.form.s3Endpoint" :label="t('adminSettings.s3Endpoint')" />
        <RinInput
          id="s3-host"
          v-model="props.form.s3AccessHost"
          :label="t('adminSettings.s3AccessHost')"
        />
        <RinInput id="s3-bucket" v-model="props.form.s3Bucket" :label="t('adminSettings.s3Bucket')" />
        <RinInput id="s3-region" v-model="props.form.s3Region" :label="t('adminSettings.s3Region')" />
        <RinInput
          id="s3-ak"
          v-model="props.form.s3AccessKeyId"
          :label="t('adminSettings.s3AccessKeyId')"
        />
        <RinInput
          id="s3-sk"
          v-model="props.form.s3SecretKey"
          type="password"
          :label="t('adminSettings.s3SecretKey')"
        />
        <RinInput
          id="s3-folder"
          v-model="props.form.s3Folder"
          :label="t('adminSettings.s3Folder')"
          placeholder="uploads"
        />
      </RinGrid>
      <RinCheckbox
        id="s3-path-style"
        v-model="props.form.s3ForcePathStyle"
        :label="t('adminSettings.s3ForcePathStyle')"
      />
    </RinColumn>
  </RinCard>

  <RinCard variant="elevated" padding="md">
    <RinColumn :gap="4">
      <RinRow align="center" justify="between" wrap>
        <h2 class="rin-text" data-size="sm" data-weight="semibold">
          {{ t("adminSettings.aiSection") }}
        </h2>
        <RinRow :gap="2">
          <RinBadge :tone="props.form.workersAiBound ? 'success' : 'muted'">
            {{
              props.form.workersAiBound
                ? t("adminSettings.workersAiBound", { name: props.form.workersAiBindingName ?? "AI" })
                : t("adminSettings.workersAiNotBound")
            }}
          </RinBadge>
          <RinBadge v-if="props.form.hasAiKey" tone="success">
            {{ t("adminSettings.secretSet") }}
          </RinBadge>
        </RinRow>
      </RinRow>
      <p class="rin-text" data-size="xs" data-tone="muted" style="line-height: 1.6;">
        {{ t("adminSettings.workersAiHint") }}
      </p>
      <RinColumn
        v-if="props.form.workersAiBound"
        :gap="1"
        style="padding-bottom: 0.75rem; border-bottom: 1px solid var(--rin-border);"
      >
        <RinInput
          id="workers-ai-model"
          v-model="props.form.workersAiModel"
          :label="t('adminSettings.workersAiModel')"
          :placeholder="DEFAULT_WORKERS_AI_MODEL"
        />
        <p class="rin-text" data-size="xs" data-tone="muted" style="line-height: 1.5;">
          {{ t("adminSettings.workersAiModelHint") }}
        </p>
      </RinColumn>
      <RinGrid :cols="3" :gap="3">
        <RinInput id="ai-url" v-model="props.form.aiApiUrl" :label="t('adminSettings.aiApiUrl')" />
        <RinInput id="ai-model" v-model="props.form.aiModel" :label="t('adminSettings.aiModel')" />
        <RinInput
          id="ai-key"
          v-model="props.form.aiApiKey"
          type="password"
          :label="t('adminSettings.aiApiKey')"
        />
      </RinGrid>
    </RinColumn>
  </RinCard>

  <RinCard variant="elevated" padding="md">
    <RinColumn :gap="4">
      <RinRow align="center" justify="between" wrap>
        <h2 class="rin-text" data-size="sm" data-weight="semibold">
          {{ t("adminSettings.webhookSection") }}
        </h2>
        <RinBadge v-if="props.form.hasWebhookSecret" tone="success">
          {{ t("adminSettings.secretSet") }}
        </RinBadge>
      </RinRow>
      <RinGrid :cols="2" :gap="3">
        <RinInput id="wh-url" v-model="props.form.webhookUrl" :label="t('adminSettings.webhookUrl')" />
        <RinInput
          id="wh-sec"
          v-model="props.form.webhookSecret"
          type="password"
          :label="t('adminSettings.webhookSecret')"
        />
      </RinGrid>
    </RinColumn>
  </RinCard>

  <RinCard variant="elevated" padding="md">
    <RinColumn :gap="4">
      <RinRow align="center" justify="between" wrap>
        <h2 class="rin-text" data-size="sm" data-weight="semibold">
          {{ t("adminSettings.moderationSection") }}
        </h2>
        <RinBadge v-if="props.form.hasTurnstileSecret" tone="success">
          {{ t("adminSettings.secretSet") }}
        </RinBadge>
      </RinRow>
      <RinRow :gap="6" wrap>
        <RinCheckbox
          id="s-comments-approval"
          v-model="props.form.commentsRequireApproval"
          :label="t('adminSettings.commentsRequireApproval')"
        />
        <RinCheckbox
          id="s-friends-auto"
          v-model="props.form.friendsAutoAccept"
          :label="t('adminSettings.friendsAutoAccept')"
        />
      </RinRow>
      <RinColumn :gap="3" style="padding-top: 0.75rem; border-top: 1px solid var(--rin-border);">
        <RinCheckbox
          id="s-turnstile-enabled"
          v-model="props.form.turnstileEnabled"
          :label="t('adminSettings.turnstileEnabled')"
        />
        <RinGrid :cols="2" :gap="3">
          <RinInput
            id="ts-site"
            v-model="props.form.turnstileSiteKey"
            :label="t('adminSettings.turnstileSiteKey')"
          />
          <RinInput
            id="ts-sec"
            v-model="props.form.turnstileSecretKey"
            type="password"
            :label="t('adminSettings.turnstileSecretKey')"
          />
        </RinGrid>
      </RinColumn>
    </RinColumn>
  </RinCard>

  <RinCard variant="elevated" padding="md">
    <RinColumn :gap="4">
      <RinRow align="center" justify="between" wrap>
        <h2 class="rin-text" data-size="sm" data-weight="semibold">
          {{ t("adminSettings.oauthSection") }}
        </h2>
        <RinBadge v-if="props.form.hasGithubSecret" tone="success">
          {{ t("adminSettings.secretSet") }}
        </RinBadge>
      </RinRow>
      <RinCheckbox
        id="s-gh-enabled"
        v-model="props.form.githubEnabled"
        :label="t('adminSettings.githubOAuth')"
      />
      <RinGrid :cols="2" :gap="3">
        <RinInput
          id="gh-id"
          v-model="props.form.githubClientId"
          :label="t('adminSettings.githubClientId')"
        />
        <RinInput
          id="gh-sec"
          v-model="props.form.githubClientSecret"
          type="password"
          :label="t('adminSettings.githubClientSecret')"
        />
      </RinGrid>
    </RinColumn>
  </RinCard>
</template>
