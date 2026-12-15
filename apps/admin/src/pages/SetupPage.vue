<script setup lang="ts">
import type { SupportedLocale } from "@rin/contracts";
import { RinButton, RinCard, RinInput, RinLocaleMenu, RinSelect } from "@rin/ui";
import { ref } from "vue";
import { useRouter } from "vue-router";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { markInitialized, setSessionUser } from "../lib/session.ts";

const router = useRouter();
const { locale, localeMenuItems, localeSelectOptions, setLocale, t } = useAdminI18n();

const siteName = ref("Rin Next");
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
  <div class="min-h-screen flex items-center justify-center p-4 bg-[var(--rin-bg)]">
    <div class="fixed top-4 right-4 z-40">
      <RinLocaleMenu :items="localeMenuItems" :aria-label="t('common.language')" @select="setLocale" />
    </div>

    <RinCard variant="elevated" padding="lg" class="w-full max-w-md">
      <h1 class="text-xl font-semibold tracking-tight">{{ t("auth.setupTitle") }}</h1>

      <form class="mt-6 space-y-4" @submit.prevent="handleSubmit">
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

        <p v-if="errorMessage" class="text-xs text-[var(--rin-danger)]">{{ errorMessage }}</p>

        <RinButton type="submit" class="w-full" :disabled="submitting">
          {{ submitting ? t("auth.creating") : t("auth.createSite") }}
        </RinButton>
      </form>
    </RinCard>
  </div>
</template>
