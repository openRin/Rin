<script setup lang="ts">
import { RinButton, RinCard, RinColumn, RinInput, RinLocaleMenu } from "@openrin/ui";
import { computed, ref } from "vue";
import { useRouter } from "vue-router";
import { ADMIN_PLUGINS } from "../generated/plugins.ts";
import { apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { setSessionUser } from "../lib/session.ts";
import { toastApiError } from "../lib/ui-utils.ts";

const router = useRouter();
const { locale, t, localeMenuItems, setLocale } = useAdminI18n();

const username = ref("");
const password = ref("");
const submitting = ref(false);
const loginNoticePlugins = computed(() =>
  ADMIN_PLUGINS.filter((plugin) => Boolean(plugin.loginNotice)),
);

function handlePluginPrefill(payload: { username?: string; password?: string }) {
  if (!username.value && payload.username) {
    username.value = payload.username;
  }
  if (!password.value && payload.password) {
    password.value = payload.password;
  }
}

async function handleSubmit() {
  submitting.value = true;
  try {
    const res = await apiClient.login({
      username: username.value,
      password: password.value,
    });
    setSessionUser(res.user);
    await router.replace("/");
  } catch (err) {
    toastApiError(err, t("common.error"));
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

        <template v-for="plugin in loginNoticePlugins" :key="plugin.id">
          <component :is="plugin.loginNotice" :locale="locale" @prefill="handlePluginPrefill" />
        </template>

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

            <RinButton type="submit" style="width: 100%;" :disabled="submitting">
              {{ submitting ? t("auth.signingIn") : t("auth.signIn") }}
            </RinButton>
          </RinColumn>
        </form>
      </RinColumn>
    </RinCard>
  </div>
</template>
