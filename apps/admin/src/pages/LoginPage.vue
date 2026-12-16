<script setup lang="ts">
import {
  RinBadge,
  RinButton,
  RinCard,
  RinColumn,
  RinInput,
  RinLocaleMenu,
  RinRow,
} from "@openrin/ui";
import { Info } from "lucide-vue-next";
import { computed, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { ensureSetupStatus, sessionState, setSessionUser } from "../lib/session.ts";
import { toastApiError } from "../lib/ui-utils.ts";

const router = useRouter();
const { t, localeMenuItems, setLocale } = useAdminI18n();

const username = ref("");
const password = ref("");
const submitting = ref(false);
const demoInfo = computed(() => sessionState.demo);

function applyDemoDefaults() {
  const demo = sessionState.demo;
  if (!demo?.enabled) return;
  if (!username.value) username.value = demo.username;
  if (!password.value) password.value = demo.password;
}

watch(demoInfo, () => applyDemoDefaults(), { immediate: true });

onMounted(async () => {
  if (sessionState.initialized === null || !sessionState.demo) {
    await ensureSetupStatus(true).catch(() => {});
  }
  applyDemoDefaults();
});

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

        <RinCard v-if="demoInfo?.enabled" variant="bordered" padding="sm">
          <RinColumn :gap="2">
            <RinRow :gap="2" align="center">
              <Info :size="15" />
              <RinBadge tone="accent">{{ t("auth.demoTitle") }}</RinBadge>
            </RinRow>
            <p class="rin-text" data-size="xs" data-tone="muted">{{ t("auth.demoDesc") }}</p>
            <RinRow :gap="2" align="center" wrap>
              <RinBadge tone="muted">{{ t("auth.username") }}: {{ demoInfo.username }}</RinBadge>
              <RinBadge tone="muted">{{ t("auth.password") }}: {{ demoInfo.password }}</RinBadge>
            </RinRow>
          </RinColumn>
        </RinCard>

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
