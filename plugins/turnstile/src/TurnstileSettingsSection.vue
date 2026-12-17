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

const turnstile = computed(() =>
  ensureSettingsSection(props.form, "turnstile", {
    enabled: false,
    siteKey: "",
    secretKey: "",
    hasSecretKey: false,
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
</template>
