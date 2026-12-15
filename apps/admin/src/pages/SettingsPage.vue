<script setup lang="ts">
import {
  type AdminSettingsResponse,
  LOCALE_LABELS,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from "@openrin/contracts";
import { renderMarkdownEdgeFallback } from "@openrin/markdown/edge";
import {
  RinBadge,
  RinButton,
  RinCard,
  RinCheckbox,
  RinColumn,
  RinGrid,
  RinImageUpload,
  RinInput,
  RinRow,
  RinSelect,
  RinTextarea,
  toast,
} from "@openrin/ui";
import { User } from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAvatarUpload } from "../lib/avatar-upload.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { sessionState } from "../lib/session.ts";

const { localeSelectOptions, t } = useAdminI18n();
const { uploadAvatar, avatarLabels } = useAvatarUpload();
const loading = ref(true);
const saving = ref(false);

const siteName = ref("");
const siteDescription = ref("");
const siteAvatar = ref("");
const siteFavicon = ref("");
const siteFooter = ref("");
const pageSize = ref(10);

const footerPreviewHtml = computed(() =>
  siteFooter.value.trim() ? renderMarkdownEdgeFallback(siteFooter.value).renderedHtml : "",
);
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
const s3Folder = ref("");
const s3SecretKey = ref("");
const hasS3Secret = ref(false);
const r2Bound = ref(false);
const r2BindingName = ref<string | null>(null);

const aiApiUrl = ref("");
const aiModel = ref("");
const aiPrompt = ref("");
const aiApiKey = ref("");
const hasAiKey = ref(false);
const workersAiBound = ref(false);
const workersAiBindingName = ref<string | null>(null);

const webhookUrl = ref("");
const webhookSecret = ref("");
const hasWebhookSecret = ref(false);

const commentsRequireApproval = ref(false);
const friendsAutoAccept = ref(false);
const turnstileEnabled = ref(false);
const turnstileSiteKey = ref("");
const turnstileSecretKey = ref("");
const hasTurnstileSecret = ref(false);
const lastSavedSettings = ref<AdminSettingsResponse | null>(null);
const savedSnapshot = ref("");

function buildSnapshot(): string {
  return JSON.stringify({
    siteName: siteName.value,
    siteDescription: siteDescription.value,
    siteAvatar: siteAvatar.value,
    siteFavicon: siteFavicon.value,
    siteFooter: siteFooter.value,
    pageSize: pageSize.value,
    defaultLocale: defaultLocale.value,
    enabledLocales: enabledLocales.value,
    showUntranslatedInList: showUntranslatedInList.value,
    corsOriginsText: corsOriginsText.value,
    githubEnabled: githubEnabled.value,
    githubClientId: githubClientId.value,
    githubClientSecret: githubClientSecret.value,
    s3Endpoint: s3Endpoint.value,
    s3Bucket: s3Bucket.value,
    s3Region: s3Region.value,
    s3AccessHost: s3AccessHost.value,
    s3AccessKeyId: s3AccessKeyId.value,
    s3ForcePathStyle: s3ForcePathStyle.value,
    s3Folder: s3Folder.value,
    s3SecretKey: s3SecretKey.value,
    aiApiUrl: aiApiUrl.value,
    aiModel: aiModel.value,
    aiPrompt: aiPrompt.value,
    aiApiKey: aiApiKey.value,
    webhookUrl: webhookUrl.value,
    webhookSecret: webhookSecret.value,
    commentsRequireApproval: commentsRequireApproval.value,
    friendsAutoAccept: friendsAutoAccept.value,
    turnstileEnabled: turnstileEnabled.value,
    turnstileSiteKey: turnstileSiteKey.value,
    turnstileSecretKey: turnstileSecretKey.value,
  });
}

const hasChanges = computed(
  () => Boolean(savedSnapshot.value) && buildSnapshot() !== savedSnapshot.value,
);

function applySettings(s: AdminSettingsResponse) {
  lastSavedSettings.value = s;
  githubClientSecret.value = "";
  s3SecretKey.value = "";
  aiApiKey.value = "";
  webhookSecret.value = "";
  turnstileSecretKey.value = "";

  siteName.value = s.siteName;
  siteDescription.value = s.siteDescription;
  siteAvatar.value = s.siteAvatar;
  siteFavicon.value = s.siteFavicon ?? "";
  siteFooter.value = s.siteFooter ?? "";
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
  s3Folder.value = s.storage.s3Folder;
  hasS3Secret.value = s.storage.hasSecretKey;
  r2Bound.value = s.storage.r2Bound;
  r2BindingName.value = s.storage.r2BindingName;

  aiApiUrl.value = s.ai.apiUrl;
  aiModel.value = s.ai.model;
  aiPrompt.value = s.ai.prompt;
  hasAiKey.value = s.ai.hasApiKey;
  workersAiBound.value = s.ai.workersAiBound;
  workersAiBindingName.value = s.ai.workersAiBindingName;

  webhookUrl.value = s.webhook.url;
  hasWebhookSecret.value = s.webhook.hasSecret;

  commentsRequireApproval.value = s.comments.requireApproval;
  friendsAutoAccept.value = s.friends.autoAccept;
  turnstileEnabled.value = s.turnstile.enabled;
  turnstileSiteKey.value = s.turnstile.siteKey;
  hasTurnstileSecret.value = s.turnstile.hasSecretKey;
  savedSnapshot.value = buildSnapshot();
}

const cachedSettings = apiClient.peekAdminSettings();
if (cachedSettings) {
  applySettings(cachedSettings);
  loading.value = false;
}

onMounted(async () => {
  try {
    const s = await apiClient.getAdminSettings();
    if (!hasChanges.value) {
      applySettings(s);
    }
  } finally {
    loading.value = false;
  }
});

function handleReset() {
  if (lastSavedSettings.value) {
    applySettings(lastSavedSettings.value);
  }
}

function applyAdminAvatar(target: "avatar" | "favicon") {
  const url = sessionState.user?.avatarUrl?.trim();
  if (!url) {
    toast.info(t("adminSettings.noAdminAvatar"));
    return;
  }
  if (target === "avatar") {
    siteAvatar.value = url;
  } else {
    siteFavicon.value = url;
  }
  toast.success(t("adminSettings.adminAvatarApplied"));
}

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
  try {
    const corsOrigins = corsOriginsText.value
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    await apiClient.updateSiteSettings({
      siteName: siteName.value,
      siteDescription: siteDescription.value,
      siteAvatar: siteAvatar.value,
      siteFavicon: siteFavicon.value,
      siteFooter: siteFooter.value,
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
        s3Folder: s3Folder.value,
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
      turnstile: {
        enabled: turnstileEnabled.value,
        siteKey: turnstileSiteKey.value,
        secretKey: turnstileSecretKey.value,
      },
    });

    if (githubClientSecret.value) hasGithubSecret.value = true;
    if (s3SecretKey.value) hasS3Secret.value = true;
    if (aiApiKey.value) hasAiKey.value = true;
    if (webhookSecret.value) hasWebhookSecret.value = true;
    if (turnstileSecretKey.value) hasTurnstileSecret.value = true;
    githubClientSecret.value = "";
    s3SecretKey.value = "";
    aiApiKey.value = "";
    webhookSecret.value = "";
    turnstileSecretKey.value = "";
    lastSavedSettings.value = apiClient.peekAdminSettings() ?? lastSavedSettings.value;
    savedSnapshot.value = buildSnapshot();
    toast.success(t("adminSettings.saved"));
  } catch (err) {
    toast.error(err instanceof ApiClientError ? err.message : t("adminSettings.saveFailed"));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div>
    <div v-if="loading" class="admin-loading">{{ t("common.loading") }}</div>
    <form v-else class="admin-settings-form" @submit.prevent="handleSave">
      <RinColumn :gap="6">
        <RinCard variant="elevated" padding="md">
          <RinColumn :gap="4">
            <h2 class="rin-text" data-size="sm" data-weight="semibold">{{ t("adminSettings.generalSection") }}</h2>
            <RinInput id="s-name" v-model="siteName" :label="t('adminSettings.siteName')" required />
            <RinGrid :cols="2" :gap="4">
              <RinImageUpload
                v-model="siteAvatar"
                :upload-fn="uploadAvatar"
                :label="t('adminSettings.siteAvatar')"
                :labels="avatarLabels"
                :aspect-ratio="1"
                :output-width="512"
                shape="circle"
              >
                <template #actions="{ busy }">
                  <RinButton
                    type="button"
                    variant="secondary"
                    size="sm"
                    :disabled="busy"
                    @click="applyAdminAvatar('avatar')"
                  >
                    <User :size="14" />
                    <span>{{ t("adminSettings.useAdminAvatar") }}</span>
                  </RinButton>
                </template>
              </RinImageUpload>
              <RinImageUpload
                v-model="siteFavicon"
                :upload-fn="uploadAvatar"
                :label="t('adminSettings.siteFavicon')"
                :labels="avatarLabels"
                :aspect-ratio="1"
                :output-width="256"
                shape="rounded"
              >
                <template #actions="{ busy }">
                  <RinButton
                    type="button"
                    variant="secondary"
                    size="sm"
                    :disabled="busy"
                    @click="applyAdminAvatar('favicon')"
                  >
                    <User :size="14" />
                    <span>{{ t("adminSettings.useAdminAvatar") }}</span>
                  </RinButton>
                </template>
              </RinImageUpload>
            </RinGrid>
            <RinInput id="s-desc" v-model="siteDescription" :label="t('adminSettings.siteDescription')" />

            <RinTextarea
              id="s-footer"
              v-model="siteFooter"
              :rows="3"
              :label="t('adminSettings.siteFooter')"
              :placeholder="t('adminSettings.siteFooterPlaceholder')"
            />
            <RinColumn v-if="footerPreviewHtml" :gap="1">
              <span class="rin-field-label">{{ t("adminSettings.siteFooterPreview") }}</span>
              <RinCard variant="bordered" padding="sm">
                <div
                  class="rin-prose"
                  style="font-size: 0.8125rem; text-align: center;"
                  v-html="footerPreviewHtml"
                />
              </RinCard>
            </RinColumn>
          </RinColumn>
        </RinCard>

        <RinCard variant="elevated" padding="md">
          <RinColumn :gap="4">
            <h2 class="rin-text" data-size="sm" data-weight="semibold">{{ t("adminSettings.i18nSection") }}</h2>
            <RinGrid :cols="2" :gap="4">
              <RinSelect
                id="s-def-loc"
                :model-value="defaultLocale"
                :label="t('adminSettings.defaultLocale')"
                :options="localeSelectOptions"
                @update:model-value="defaultLocale = $event as SupportedLocale"
              />
              <div class="rin-field">
                <label for="s-page-size" class="rin-field-label">{{ t("adminSettings.pageSize") }}</label>
                <input
                  id="s-page-size"
                  v-model.number="pageSize"
                  type="number"
                  min="1"
                  max="50"
                  class="rin-input"
                />
              </div>
            </RinGrid>

            <RinColumn :gap="2">
              <span class="rin-field-label">{{ t("adminSettings.enabledLocales") }}</span>
              <RinRow :gap="2" wrap>
                <button
                  v-for="loc in SUPPORTED_LOCALES"
                  :key="loc"
                  type="button"
                  class="admin-locale-tab"
                  :data-active="enabledLocales.includes(loc) ? 'true' : undefined"
                  :style="enabledLocales.includes(loc) ? undefined : 'opacity: 0.6;'"
                  @click="toggleLocale(loc)"
                >
                  {{ LOCALE_LABELS[loc] }}
                </button>
              </RinRow>
            </RinColumn>

            <RinCheckbox
              id="s-show-untranslated"
              v-model="showUntranslatedInList"
              :label="t('adminSettings.showUntranslated')"
            />
          </RinColumn>
        </RinCard>

        <RinCard variant="elevated" padding="md">
          <RinColumn :gap="4">
            <RinRow align="center" justify="between" wrap>
              <h2 class="rin-text" data-size="sm" data-weight="semibold">{{ t("adminSettings.s3Section") }}</h2>
              <RinRow :gap="2">
                <RinBadge :tone="r2Bound ? 'success' : 'muted'">
                  {{ r2Bound ? t("adminSettings.r2Bound", { name: r2BindingName ?? "R2" }) : t("adminSettings.r2NotBound") }}
                </RinBadge>
                <RinBadge v-if="hasS3Secret" tone="success">{{ t("adminSettings.secretSet") }}</RinBadge>
              </RinRow>
            </RinRow>
            <p class="rin-text" data-size="xs" data-tone="muted" style="line-height: 1.6;">
              {{ t("adminSettings.r2Hint") }}
            </p>
            <RinGrid :cols="2" :gap="3">
              <RinInput id="s3-ep" v-model="s3Endpoint" :label="t('adminSettings.s3Endpoint')" />
              <RinInput id="s3-host" v-model="s3AccessHost" :label="t('adminSettings.s3AccessHost')" />
              <RinInput id="s3-bucket" v-model="s3Bucket" :label="t('adminSettings.s3Bucket')" />
              <RinInput id="s3-region" v-model="s3Region" :label="t('adminSettings.s3Region')" />
              <RinInput id="s3-ak" v-model="s3AccessKeyId" :label="t('adminSettings.s3AccessKeyId')" />
              <RinInput id="s3-sk" v-model="s3SecretKey" type="password" :label="t('adminSettings.s3SecretKey')" />
              <RinInput id="s3-folder" v-model="s3Folder" :label="t('adminSettings.s3Folder')" placeholder="uploads" />
            </RinGrid>
            <RinCheckbox
              id="s3-path-style"
              v-model="s3ForcePathStyle"
              :label="t('adminSettings.s3ForcePathStyle')"
            />
          </RinColumn>
        </RinCard>

        <RinCard variant="elevated" padding="md">
          <RinColumn :gap="4">
            <RinRow align="center" justify="between" wrap>
              <h2 class="rin-text" data-size="sm" data-weight="semibold">{{ t("adminSettings.aiSection") }}</h2>
              <RinRow :gap="2">
                <RinBadge :tone="workersAiBound ? 'success' : 'muted'">
                  {{
                    workersAiBound
                      ? t("adminSettings.workersAiBound", { name: workersAiBindingName ?? "AI" })
                      : t("adminSettings.workersAiNotBound")
                  }}
                </RinBadge>
                <RinBadge v-if="hasAiKey" tone="success">{{ t("adminSettings.secretSet") }}</RinBadge>
              </RinRow>
            </RinRow>
            <p class="rin-text" data-size="xs" data-tone="muted" style="line-height: 1.6;">
              {{ t("adminSettings.workersAiHint") }}
            </p>
            <RinGrid :cols="3" :gap="3">
              <RinInput id="ai-url" v-model="aiApiUrl" :label="t('adminSettings.aiApiUrl')" />
              <RinInput id="ai-model" v-model="aiModel" :label="t('adminSettings.aiModel')" />
              <RinInput id="ai-key" v-model="aiApiKey" type="password" :label="t('adminSettings.aiApiKey')" />
            </RinGrid>
          </RinColumn>
        </RinCard>

        <RinCard variant="elevated" padding="md">
          <RinColumn :gap="4">
            <RinRow align="center" justify="between" wrap>
              <h2 class="rin-text" data-size="sm" data-weight="semibold">{{ t("adminSettings.webhookSection") }}</h2>
              <RinBadge v-if="hasWebhookSecret" tone="success">{{ t("adminSettings.secretSet") }}</RinBadge>
            </RinRow>
            <RinGrid :cols="2" :gap="3">
              <RinInput id="wh-url" v-model="webhookUrl" :label="t('adminSettings.webhookUrl')" />
              <RinInput id="wh-sec" v-model="webhookSecret" type="password" :label="t('adminSettings.webhookSecret')" />
            </RinGrid>
          </RinColumn>
        </RinCard>

        <RinCard variant="elevated" padding="md">
          <RinColumn :gap="4">
            <RinRow align="center" justify="between" wrap>
              <h2 class="rin-text" data-size="sm" data-weight="semibold">{{ t("adminSettings.moderationSection") }}</h2>
              <RinBadge v-if="hasTurnstileSecret" tone="success">{{ t("adminSettings.secretSet") }}</RinBadge>
            </RinRow>
            <RinRow :gap="6" wrap>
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
            </RinRow>
            <RinColumn :gap="3" style="padding-top: 0.75rem; border-top: 1px solid var(--rin-border);">
              <RinCheckbox
                id="s-turnstile-enabled"
                v-model="turnstileEnabled"
                :label="t('adminSettings.turnstileEnabled')"
              />
              <RinGrid :cols="2" :gap="3">
                <RinInput id="ts-site" v-model="turnstileSiteKey" :label="t('adminSettings.turnstileSiteKey')" />
                <RinInput
                  id="ts-sec"
                  v-model="turnstileSecretKey"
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
              <h2 class="rin-text" data-size="sm" data-weight="semibold">{{ t("adminSettings.oauthSection") }}</h2>
              <RinBadge v-if="hasGithubSecret" tone="success">{{ t("adminSettings.secretSet") }}</RinBadge>
            </RinRow>
            <RinCheckbox
              id="s-gh-enabled"
              v-model="githubEnabled"
              :label="t('adminSettings.githubOAuth')"
            />
            <RinGrid :cols="2" :gap="3">
              <RinInput id="gh-id" v-model="githubClientId" :label="t('adminSettings.githubClientId')" />
              <RinInput
                id="gh-sec"
                v-model="githubClientSecret"
                type="password"
                :label="t('adminSettings.githubClientSecret')"
              />
            </RinGrid>
          </RinColumn>
        </RinCard>

        <RinCard variant="elevated" padding="md">
          <RinColumn :gap="4">
            <h2 class="rin-text" data-size="sm" data-weight="semibold">{{ t("adminSettings.corsSection") }}</h2>
            <RinTextarea
              id="s-cors"
              v-model="corsOriginsText"
              :label="t('adminSettings.corsOrigins')"
              :rows="2"
              :placeholder="t('adminSettings.corsPlaceholder')"
              class="admin-mono-textarea"
            />
          </RinColumn>
        </RinCard>

      </RinColumn>

      <Transition name="admin-save-bar">
        <div
          v-if="hasChanges || saving"
          class="admin-save-bar"
          role="region"
          :aria-label="t('adminSettings.unsavedNotice')"
        >
          <RinRow align="center" justify="between" :gap="3" wrap>
            <RinRow align="center" :gap="2">
              <span class="admin-save-bar-dot" aria-hidden="true" />
              <span class="rin-text" data-size="xs" data-weight="medium">
                {{ t("adminSettings.unsavedNotice") }}
              </span>
            </RinRow>
            <RinRow align="center" :gap="2">
              <RinButton
                type="button"
                variant="secondary"
                size="sm"
                :disabled="saving"
                @click="handleReset"
              >
                {{ t("adminSettings.resetChanges") }}
              </RinButton>
              <RinButton type="submit" size="sm" :disabled="saving">
                {{ saving ? t("common.saving") : t("adminSettings.saveButton") }}
              </RinButton>
            </RinRow>
          </RinRow>
        </div>
      </Transition>
    </form>
  </div>
</template>
