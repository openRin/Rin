<script setup lang="ts">
import type { SupportedLocale } from "@rin/contracts";
import {
  RinAlert,
  RinButton,
  RinCard,
  RinColumn,
  RinInput,
  RinLocaleMenu,
  RinSelect,
} from "@rin/ui";
import { ref } from "vue";
import { useRouter } from "vue-router";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { markInitialized, setSessionUser } from "../lib/session.ts";

const router = useRouter();
const { locale, localeMenuItems, localeSelectOptions, setLocale, t } = useAdminI18n();

const siteName = ref("Rin");
const siteDescription = ref("");
const defaultLocale = ref<SupportedLocale>(locale.value);
const username = ref("admin");
const password = ref("");
const errorMessage = ref("");
const submitting = ref(false);

async function handleSubmit() {
  errorMessage.value = "";
  submitting.value = true;
  try {
    const res = await apiClient.setupSite({
      siteName: siteName.value,
      siteDescription: siteDescription.value,
      defaultLocale: defaultLocale.value,
      username: username.value,
      password: password.value,
    });
    markInitialized();
    setSessionUser(res.user);
    await router.replace("/");
  } catch (err) {
    errorMessage.value = err instanceof ApiClientError ? err.message : t("common.error");
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div class="admin-auth-screen">
    <div style="position: fixed; top: 1rem; right: 1rem; z-index: 40;">
      <RinLocaleMenu :items="localeMenuItems" :aria-label="t('common.language')" @select="setLocale" />
    </div>

    <RinCard variant="elevated" padding="lg" class="admin-auth-card-lg">
      <RinColumn :gap="6">
        <h1 class="rin-text" data-size="xl" data-weight="semibold">{{ t("auth.setupTitle") }}</h1>

        <form @submit.prevent="handleSubmit">
          <RinColumn :gap="4">
            <RinInput id="site-name" v-model="siteName" :label="t('auth.siteName')" required />
            <RinInput id="site-desc" v-model="siteDescription" :label="t('auth.siteDescription')" />

            <RinSelect
              id="default-locale"
              :model-value="defaultLocale"
              :label="t('auth.defaultLocale')"
              :options="localeSelectOptions"
              @update:model-value="defaultLocale = $event as SupportedLocale"
            />

            <RinInput
              id="admin-user"
              v-model="username"
              :label="t('auth.adminUsername')"
              autocomplete="username"
              required
            />
            <RinInput
              id="admin-pass"
              v-model="password"
              type="password"
              :label="t('auth.adminPassword')"
              autocomplete="new-password"
              required
            />

            <RinAlert v-if="errorMessage" tone="error">{{ errorMessage }}</RinAlert>

            <RinButton type="submit" style="width: 100%;" :disabled="submitting">
              {{ submitting ? t("auth.creating") : t("auth.createSite") }}
            </RinButton>
          </RinColumn>
        </form>
      </RinColumn>
    </RinCard>
  </div>
</template>
