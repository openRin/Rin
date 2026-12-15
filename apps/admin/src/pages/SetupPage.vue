<script setup lang="ts">
import { LOCALE_LABELS, SUPPORTED_LOCALES, type SupportedLocale } from "@rin/contracts";
import { createTranslator } from "@rin/i18n";
import { RinButton, RinCard, RinInput } from "@rin/ui";
import { ref } from "vue";
import { useRouter } from "vue-router";
import { ApiClientError, apiClient } from "../lib/api-client.ts";

const router = useRouter();
const t = createTranslator("zh-CN");

const siteName = ref("Rin Next");
const siteDescription = ref("An edge-native, modular personal publication");
const defaultLocale = ref<SupportedLocale>("zh-CN");
const username = ref("admin");
const password = ref("");
const errorMessage = ref("");
const submitting = ref(false);

async function handleSubmit() {
  errorMessage.value = "";
  submitting.value = true;
  try {
    await apiClient.setupSite({
      siteName: siteName.value,
      siteDescription: siteDescription.value,
      defaultLocale: defaultLocale.value,
      username: username.value,
      password: password.value,
    });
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
    <RinCard variant="elevated" padding="lg" class="w-full max-w-md">
      <h1 class="text-xl font-semibold tracking-tight">{{ t("auth.setupTitle") }}</h1>
      <p class="mt-1.5 text-xs text-[var(--rin-text-muted)]">{{ t("auth.setupSubtitle") }}</p>

      <form class="mt-6 space-y-4" @submit.prevent="handleSubmit">
        <RinInput id="site-name" v-model="siteName" :label="t('auth.siteName')" required />
        <RinInput id="site-desc" v-model="siteDescription" :label="t('auth.siteDescription')" />

        <div class="flex flex-col gap-1.5">
          <label for="default-locale" class="text-xs font-medium text-[var(--rin-text)]">
            {{ t("auth.defaultLocale") }}
          </label>
          <select
            id="default-locale"
            v-model="defaultLocale"
            class="h-9 rounded-[var(--rin-radius-md)] border border-[var(--rin-border)] bg-[var(--rin-surface)] px-3 text-sm text-[var(--rin-text)]"
          >
            <option v-for="loc in SUPPORTED_LOCALES" :key="loc" :value="loc">
              {{ LOCALE_LABELS[loc] }} ({{ loc }})
            </option>
          </select>
        </div>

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
