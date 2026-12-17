<script setup lang="ts">
import {
  AdminSectionCard,
  ensureSettingsSection,
  type SettingsFormState,
  useAdminI18n,
} from "@openrin/admin-sdk";
import { RinBadge, RinCheckbox, RinGrid, RinInput } from "@openrin/ui";
import { computed } from "vue";

const props = defineProps<{
  form: SettingsFormState;
}>();

const { t } = useAdminI18n();

const turnstile = computed(() =>
  ensureSettingsSection(props.form, "turnstile", {
    enabled: false,
    siteKey: "",
    secretKey: "",
    hasSecretKey: false,
  }),
);

const oauth = computed(() =>
  ensureSettingsSection(props.form, "oauth", {
    github: {
      enabled: false,
      clientId: "",
      clientSecret: "",
      hasClientSecret: false,
    },
  }),
);
</script>

<template>
  <AdminSectionCard :title="t('adminSettings.moderationSection')">
    <template #badges>
      <RinBadge v-if="turnstile.hasSecretKey" tone="success">
        {{ t("adminSettings.secretSet") }}
      </RinBadge>
    </template>
    <RinCheckbox
      id="s-turnstile-enabled"
      v-model="turnstile.enabled"
      :label="t('adminSettings.turnstileEnabled')"
    />
    <RinGrid v-if="turnstile.enabled" :cols="2" :gap="3">
      <RinInput
        id="ts-site"
        v-model="turnstile.siteKey"
        :label="t('adminSettings.turnstileSiteKey')"
      />
      <RinInput
        id="ts-sec"
        v-model="turnstile.secretKey"
        type="password"
        :label="t('adminSettings.turnstileSecretKey')"
      />
    </RinGrid>
  </AdminSectionCard>

  <AdminSectionCard :title="t('adminSettings.oauthSection')">
    <template #badges>
      <RinBadge v-if="oauth.github.hasClientSecret" tone="success">
        {{ t("adminSettings.secretSet") }}
      </RinBadge>
    </template>
    <RinCheckbox
      id="s-gh-enabled"
      v-model="oauth.github.enabled"
      :label="t('adminSettings.githubOAuth')"
    />
    <RinGrid v-if="oauth.github.enabled" :cols="2" :gap="3">
      <RinInput
        id="gh-id"
        v-model="oauth.github.clientId"
        :label="t('adminSettings.githubClientId')"
      />
      <RinInput
        id="gh-sec"
        v-model="oauth.github.clientSecret"
        type="password"
        :label="t('adminSettings.githubClientSecret')"
      />
    </RinGrid>
  </AdminSectionCard>
</template>
