<script setup lang="ts">
import { RinButton, RinCard, RinInput, RinLocaleMenu } from "@rin/ui";
import { ref } from "vue";
import { useRouter } from "vue-router";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { setSessionUser } from "../lib/session.ts";

const router = useRouter();
const { t, localeMenuItems, setLocale } = useAdminI18n();

const username = ref("");
const password = ref("");
const errorMessage = ref("");
const submitting = ref(false);

async function handleSubmit() {
  errorMessage.value = "";
  submitting.value = true;
  try {
    const res = await apiClient.login({
      username: username.value,
      password: password.value,
    });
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

    <RinCard variant="elevated" padding="lg" class="w-full max-w-sm">
      <h1 class="text-xl font-semibold tracking-tight">{{ t("auth.loginTitle") }}</h1>

      <form class="mt-6 space-y-4" @submit.prevent="handleSubmit">
        <RinInput
          id="login-user"
          v-model="username"
          :label="t('auth.username')"
          autocomplete="username"
          required
        />
        <RinInput
          id="login-pass"
          v-model="password"
          type="password"
          :label="t('auth.password')"
          autocomplete="current-password"
          required
        />

        <p v-if="errorMessage" class="text-xs text-[var(--rin-danger)]">{{ errorMessage }}</p>

        <RinButton type="submit" class="w-full" :disabled="submitting">
          {{ submitting ? t("auth.signingIn") : t("auth.signIn") }}
        </RinButton>
      </form>
    </RinCard>
  </div>
</template>
