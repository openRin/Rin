<script setup lang="ts">
import {
  ensureSettingsSection,
  type SettingsFormState,
  useAdminI18n,
} from "@openrin/admin-runtime";
import { AdminSectionCard } from "@openrin/admin-ui";
import { RinBadge, RinCheckbox, RinGrid, RinInput } from "@openrin/ui";
import { computed } from "vue";

const props = defineProps<{
  form: SettingsFormState;
}>();

const { t } = useAdminI18n();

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
