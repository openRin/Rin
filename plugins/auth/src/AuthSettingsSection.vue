<script setup lang="ts">
import { AdminSectionCard, type SettingsFormState, useAdminI18n } from "@openrin/admin-sdk";
import { RinBadge, RinCheckbox, RinGrid, RinInput } from "@openrin/ui";

const props = defineProps<{
  form: SettingsFormState;
}>();

const { t } = useAdminI18n();
</script>

<template>
  <AdminSectionCard :title="t('adminSettings.moderationSection')">
    <template #badges>
      <RinBadge v-if="props.form.hasTurnstileSecret" tone="success">
        {{ t("adminSettings.secretSet") }}
      </RinBadge>
    </template>
    <RinCheckbox
      id="s-turnstile-enabled"
      v-model="props.form.turnstileEnabled"
      :label="t('adminSettings.turnstileEnabled')"
    />
    <RinGrid v-if="props.form.turnstileEnabled" :cols="2" :gap="3">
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
  </AdminSectionCard>

  <AdminSectionCard :title="t('adminSettings.oauthSection')">
    <template #badges>
      <RinBadge v-if="props.form.hasGithubSecret" tone="success">
        {{ t("adminSettings.secretSet") }}
      </RinBadge>
    </template>
    <RinCheckbox
      id="s-gh-enabled"
      v-model="props.form.githubEnabled"
      :label="t('adminSettings.githubOAuth')"
    />
    <RinGrid v-if="props.form.githubEnabled" :cols="2" :gap="3">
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
  </AdminSectionCard>
</template>
