<script setup lang="ts">
import {
  LOCALE_LABELS,
  SUPPORTED_LOCALES,
  type SupportedLocale,
  type UserDTO,
} from "@rin/contracts";
import { RinBadge, RinButton, RinCard, RinCheckbox, RinInput, RinSelect } from "@rin/ui";
import { onMounted, ref } from "vue";
import AdminShell from "../components/AdminShell.vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { ensureCurrentUser } from "../lib/session.ts";

const { localeSelectOptions, t } = useAdminI18n();
const me = ref<UserDTO | null>(null);
const loading = ref(true);
const saving = ref(false);
const message = ref("");
const errorMsg = ref("");

const siteName = ref("");
const siteDescription = ref("");
const siteAvatar = ref("");
const pageSize = ref(10);
const defaultLocale = ref<SupportedLocale>("zh-CN");
const enabledLocales = ref<SupportedLocale[]>(["zh-CN", "en"]);
const showUntranslatedInList = ref(false);
const corsOriginsText = ref("");

const githubEnabled = ref(false);
const githubClientId = ref("");
const githubClientSecret = ref("");
const hasGithubSecret = ref(false);

const s3Endpoint = ref("");
const s3Bucket = ref("");
const s3Region = ref("auto");
const s3AccessHost = ref("");
const s3AccessKeyId = ref("");
const s3ForcePathStyle = ref(false);
const s3SecretKey = ref("");
const hasS3Secret = ref(false);

const aiApiUrl = ref("");
const aiModel = ref("");
const aiPrompt = ref("");
const aiApiKey = ref("");
const hasAiKey = ref(false);

const webhookUrl = ref("");
const webhookSecret = ref("");
const hasWebhookSecret = ref(false);

const commentsRequireApproval = ref(false);
const friendsAutoAccept = ref(false);

onMounted(async () => {
  try {
    const [currentUser, s] = await Promise.all([ensureCurrentUser(), apiClient.getAdminSettings()]);
    me.value = currentUser;
    siteName.value = s.siteName;
    siteDescription.value = s.siteDescription;
    siteAvatar.value = s.siteAvatar;
    pageSize.value = s.pageSize;
    defaultLocale.value = s.i18n.defaultLocale;
    enabledLocales.value = [...s.i18n.enabledLocales];
    showUntranslatedInList.value = s.i18n.showUntranslatedInList;
    corsOriginsText.value = s.corsOrigins.join("\n");

    githubEnabled.value = s.oauth.github.enabled;
    githubClientId.value = s.oauth.github.clientId;
    hasGithubSecret.value = s.oauth.github.hasClientSecret;

    s3Endpoint.value = s.storage.s3Endpoint;
    s3Bucket.value = s.storage.s3Bucket;
    s3Region.value = s.storage.s3Region;
    s3AccessHost.value = s.storage.s3AccessHost;
    s3AccessKeyId.value = s.storage.s3AccessKeyId;
    s3ForcePathStyle.value = s.storage.s3ForcePathStyle;
    hasS3Secret.value = s.storage.hasSecretKey;

    aiApiUrl.value = s.ai.apiUrl;
    aiModel.value = s.ai.model;
    aiPrompt.value = s.ai.prompt;
    hasAiKey.value = s.ai.hasApiKey;

    webhookUrl.value = s.webhook.url;
    hasWebhookSecret.value = s.webhook.hasSecret;

    commentsRequireApproval.value = s.comments.requireApproval;
    friendsAutoAccept.value = s.friends.autoAccept;
  } finally {
    loading.value = false;
  }
});

function toggleLocale(loc: SupportedLocale) {
  if (enabledLocales.value.includes(loc)) {
    if (loc === defaultLocale.value || enabledLocales.value.length <= 1) return;
    enabledLocales.value = enabledLocales.value.filter((item) => item !== loc);
  } else {
    enabledLocales.value = [...enabledLocales.value, loc];
  }
}

async function handleSave() {
  saving.value = true;
  message.value = "";
  errorMsg.value = "";
  try {
    const corsOrigins = corsOriginsText.value
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    await apiClient.updateSiteSettings({
      siteName: siteName.value,
      siteDescription: siteDescription.value,
      siteAvatar: siteAvatar.value,
      pageSize: pageSize.value,
      i18n: {
        defaultLocale: defaultLocale.value,
        enabledLocales: enabledLocales.value,
        showUntranslatedInList: showUntranslatedInList.value,
      },
      corsOrigins,
      oauth: {
        github: {
          enabled: githubEnabled.value,
          clientId: githubClientId.value,
          clientSecret: githubClientSecret.value,
        },
      },
      storage: {
        s3Endpoint: s3Endpoint.value,
        s3Bucket: s3Bucket.value,
        s3Region: s3Region.value,
        s3AccessHost: s3AccessHost.value,
        s3AccessKeyId: s3AccessKeyId.value,
        s3ForcePathStyle: s3ForcePathStyle.value,
        s3SecretAccessKey: s3SecretKey.value,
      },
      ai: {
        apiUrl: aiApiUrl.value,
        model: aiModel.value,
        prompt: aiPrompt.value,
        apiKey: aiApiKey.value,
      },
      webhook: {
        url: webhookUrl.value,
        secret: webhookSecret.value,
      },
      comments: { requireApproval: commentsRequireApproval.value },
      friends: { autoAccept: friendsAutoAccept.value },
    });

    if (githubClientSecret.value) hasGithubSecret.value = true;
    if (s3SecretKey.value) hasS3Secret.value = true;
    if (aiApiKey.value) hasAiKey.value = true;
    if (webhookSecret.value) hasWebhookSecret.value = true;
    githubClientSecret.value = "";
    s3SecretKey.value = "";
    aiApiKey.value = "";
    webhookSecret.value = "";
    message.value = t("adminSettings.saved");
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : t("adminSettings.saveFailed");
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <AdminShell v-if="me" :user="me" :title="t('adminSettings.title')">
    <div v-if="loading" class="text-xs text-[var(--rin-text-muted)]">{{ t("common.loading") }}</div>
    <form v-else class="space-y-6" @submit.prevent="handleSave">
      <p v-if="message" class="rounded-[var(--rin-radius-md)] border border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-600 dark:text-emerald-400">
        {{ message }}
      </p>
      <p v-if="errorMsg" class="rounded-[var(--rin-radius-md)] border border-[var(--rin-danger)]/30 bg-[var(--rin-danger)]/10 px-4 py-2 text-xs text-[var(--rin-danger)]">
        {{ errorMsg }}
      </p>

      <RinCard variant="elevated" padding="md" class="space-y-4">
        <h2 class="text-sm font-semibold">{{ t("adminSettings.generalSection") }}</h2>
        <div class="grid gap-4 sm:grid-cols-2">
          <RinInput id="s-name" v-model="siteName" :label="t('adminSettings.siteName')" required />
          <RinInput id="s-avatar" v-model="siteAvatar" :label="t('adminSettings.siteAvatar')" />
        </div>
        <RinInput id="s-desc" v-model="siteDescription" :label="t('adminSettings.siteDescription')" />

        <div class="grid gap-4 sm:grid-cols-2">
          <RinSelect
            id="s-def-loc"
            :model-value="defaultLocale"
            :label="t('adminSettings.defaultLocale')"
            :options="localeSelectOptions"
            @update:model-value="defaultLocale = $event as SupportedLocale"
          />
          <div class="flex flex-col gap-1.5">
            <label for="s-page-size" class="text-xs font-medium">{{ t("adminSettings.pageSize") }}</label>
            <input
              id="s-page-size"
              v-model.number="pageSize"
              type="number"
              min="1"
              max="50"
              class="h-9 rounded-[var(--rin-radius-md)] border border-[var(--rin-border)] bg-[var(--rin-surface)] px-3 text-sm"
            />
          </div>
        </div>

        <div>
          <div class="text-xs font-medium mb-2">{{ t("adminSettings.enabledLocales") }}</div>
          <div class="flex flex-wrap gap-2">
            <button
              v-for="loc in SUPPORTED_LOCALES"
              :key="loc"
              type="button"
              class="px-3 py-1.5 rounded-[var(--rin-radius-md)] border text-xs cursor-pointer"
              :class="enabledLocales.includes(loc) ? 'border-[var(--rin-accent)] bg-[var(--rin-surface-muted)] font-medium' : 'border-[var(--rin-border)] opacity-60'"
              @click="toggleLocale(loc)"
            >
              {{ LOCALE_LABELS[loc] }}
            </button>
          </div>
        </div>

        <RinCheckbox
          id="s-show-untranslated"
          v-model="showUntranslatedInList"
          :label="t('adminSettings.showUntranslated')"
        />
      </RinCard>

      <RinCard variant="elevated" padding="md" class="space-y-4">
        <h2 class="text-sm font-semibold">{{ t("adminSettings.corsSection") }}</h2>
        <div class="flex flex-col gap-1.5">
          <label for="s-cors" class="text-xs font-medium">{{ t("adminSettings.corsOrigins") }}</label>
          <textarea
            id="s-cors"
            v-model="corsOriginsText"
            rows="2"
            :placeholder="t('adminSettings.corsPlaceholder')"
            class="rounded-[var(--rin-radius-md)] border border-[var(--rin-border)] bg-[var(--rin-surface)] p-2.5 text-xs font-mono"
          />
        </div>
        <div class="pt-2 border-t border-[var(--rin-border)] space-y-3">
          <div class="flex items-center justify-between">
            <RinCheckbox
              id="s-gh-enabled"
              v-model="githubEnabled"
              :label="t('adminSettings.githubOAuth')"
            />
            <RinBadge v-if="hasGithubSecret" tone="success">{{ t("adminSettings.secretSet") }}</RinBadge>
          </div>
          <div class="grid gap-3 sm:grid-cols-2">
            <RinInput id="gh-id" v-model="githubClientId" :label="t('adminSettings.githubClientId')" />
            <RinInput
              id="gh-sec"
              v-model="githubClientSecret"
              type="password"
              :label="t('adminSettings.githubClientSecret')"
            />
          </div>
        </div>
      </RinCard>

      <RinCard variant="elevated" padding="md" class="space-y-4">
        <div class="flex items-center justify-between">
          <h2 class="text-sm font-semibold">{{ t("adminSettings.s3Section") }}</h2>
          <RinBadge v-if="hasS3Secret" tone="success">{{ t("adminSettings.secretSet") }}</RinBadge>
        </div>
        <div class="grid gap-3 sm:grid-cols-2">
          <RinInput id="s3-ep" v-model="s3Endpoint" :label="t('adminSettings.s3Endpoint')" />
          <RinInput id="s3-host" v-model="s3AccessHost" :label="t('adminSettings.s3AccessHost')" />
          <RinInput id="s3-bucket" v-model="s3Bucket" :label="t('adminSettings.s3Bucket')" />
          <RinInput id="s3-region" v-model="s3Region" :label="t('adminSettings.s3Region')" />
          <RinInput id="s3-ak" v-model="s3AccessKeyId" :label="t('adminSettings.s3AccessKeyId')" />
          <RinInput id="s3-sk" v-model="s3SecretKey" type="password" :label="t('adminSettings.s3SecretKey')" />
        </div>
      </RinCard>

      <RinCard variant="elevated" padding="md" class="space-y-4">
        <div class="flex items-center justify-between">
          <h2 class="text-sm font-semibold">{{ t("adminSettings.integrationsSection") }}</h2>
          <div class="flex gap-2">
            <RinBadge v-if="hasAiKey" tone="success">{{ t("adminSettings.aiKeySet") }}</RinBadge>
            <RinBadge v-if="hasWebhookSecret" tone="success">{{ t("adminSettings.webhookSecretSet") }}</RinBadge>
          </div>
        </div>
        <div class="grid gap-3 sm:grid-cols-3">
          <RinInput id="ai-url" v-model="aiApiUrl" :label="t('adminSettings.aiApiUrl')" />
          <RinInput id="ai-model" v-model="aiModel" :label="t('adminSettings.aiModel')" />
          <RinInput id="ai-key" v-model="aiApiKey" type="password" :label="t('adminSettings.aiApiKey')" />
        </div>
        <div class="grid gap-3 sm:grid-cols-2">
          <RinInput id="wh-url" v-model="webhookUrl" :label="t('adminSettings.webhookUrl')" />
          <RinInput id="wh-sec" v-model="webhookSecret" type="password" :label="t('adminSettings.webhookSecret')" />
        </div>
        <div class="flex flex-wrap gap-6 pt-1">
          <RinCheckbox
            id="s-comments-approval"
            v-model="commentsRequireApproval"
            :label="t('adminSettings.commentsRequireApproval')"
          />
          <RinCheckbox
            id="s-friends-auto"
            v-model="friendsAutoAccept"
            :label="t('adminSettings.friendsAutoAccept')"
          />
        </div>
      </RinCard>

      <div class="flex justify-end">
        <RinButton type="submit" :disabled="saving">
          {{ saving ? t("common.saving") : t("adminSettings.saveButton") }}
        </RinButton>
      </div>
    </form>
  </AdminShell>
</template>
