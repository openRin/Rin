<script setup lang="ts">
import { RinAlert, RinButton, RinCard, RinColumn, RinInput, RinLocaleMenu } from "@rin/ui";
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
  <div class="admin-auth-screen">
    <div style="position: fixed; top: 1rem; right: 1rem; z-index: 40;">
      <RinLocaleMenu :items="localeMenuItems" :aria-label="t('common.language')" @select="setLocale" />
    </div>

    <RinCard variant="elevated" padding="lg" class="admin-auth-card">
      <RinColumn :gap="6">
        <h1 class="rin-text" data-size="xl" data-weight="semibold">{{ t("auth.loginTitle") }}</h1>

        <form @submit.prevent="handleSubmit">
          <RinColumn :gap="4">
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

            <RinAlert v-if="errorMessage" tone="error">{{ errorMessage }}</RinAlert>

            <RinButton type="submit" style="width: 100%;" :disabled="submitting">
              {{ submitting ? t("auth.signingIn") : t("auth.signIn") }}
            </RinButton>
          </RinColumn>
        </form>
      </RinColumn>
    </RinCard>
  </div>
</template>
