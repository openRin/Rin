<script setup lang="ts">
import type { HealthResponse, SiteBootstrapResponse, UserDTO } from "@rin/contracts";
import { createTranslator } from "@rin/i18n";
import { RinBadge, RinCard } from "@rin/ui";
import { onMounted, ref } from "vue";
import AdminShell from "../components/AdminShell.vue";
import { apiClient, IS_DETACHED_ADMIN } from "../lib/api-client.ts";

const t = createTranslator("zh-CN");
const user = ref<UserDTO | null>(null);
const health = ref<HealthResponse | null>(null);
const bootstrap = ref<SiteBootstrapResponse | null>(null);
const loading = ref(true);

onMounted(async () => {
  try {
    const [meRes, healthRes, siteRes] = await Promise.all([
      apiClient.getMe(),
      apiClient.getHealth(),
      apiClient.getSiteBootstrap(),
    ]);
    user.value = meRes.user;
    health.value = healthRes;
    bootstrap.value = siteRes;
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <div v-if="loading" class="min-h-screen flex items-center justify-center text-sm text-[var(--rin-text-muted)]">
    {{ t("common.loading") }}
  </div>

  <AdminShell v-else-if="user" :user="user">
    <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <RinCard variant="elevated" padding="md">
        <div class="text-xs text-[var(--rin-text-muted)]">{{ t("admin.systemHealth") }}</div>
        <div class="mt-2 flex items-center gap-2">
          <RinBadge :tone="health?.ok ? 'success' : 'warning'">
            {{ health?.ok ? "Healthy" : "Degraded" }}
          </RinBadge>
          <span class="text-xs text-[var(--rin-text-muted)]">v{{ health?.version }}</span>
        </div>
      </RinCard>

      <RinCard variant="elevated" padding="md">
        <div class="text-xs text-[var(--rin-text-muted)]">{{ t("admin.activeTheme") }}</div>
        <div class="mt-2 text-base font-semibold">
          {{ bootstrap?.site.activeThemeId }}
        </div>
        <div class="mt-1 text-xs text-[var(--rin-text-muted)]">
          {{ bootstrap?.themes.length ?? 0 }} registered theme(s)
        </div>
      </RinCard>

      <RinCard variant="elevated" padding="md">
        <div class="text-xs text-[var(--rin-text-muted)]">{{ t("admin.deploymentMode") }}</div>
        <div class="mt-2 text-sm font-medium">
          {{ IS_DETACHED_ADMIN ? t("admin.detached") : t("admin.embedded") }}
        </div>
      </RinCard>
    </div>

    <div class="mt-6 grid gap-4 md:grid-cols-2">
      <RinCard variant="elevated" padding="md">
        <h2 class="text-sm font-semibold mb-3">{{ t("admin.bindings") }}</h2>
        <div class="space-y-2 text-xs">
          <div class="flex items-center justify-between">
            <span>D1 Database (Required)</span>
            <RinBadge :tone="health?.bindings.db ? 'success' : 'warning'">
              {{ health?.bindings.db ? "Connected" : "Missing" }}
            </RinBadge>
          </div>
          <div class="flex items-center justify-between">
            <span>R2 Media Bucket (Optional)</span>
            <RinBadge :tone="health?.bindings.r2 ? 'success' : 'muted'">
              {{ health?.bindings.r2 ? "Bound" : "Not configured (S3 fallback)" }}
            </RinBadge>
          </div>
          <div class="flex items-center justify-between">
            <span>Cloudflare Queue (Optional)</span>
            <RinBadge :tone="health?.bindings.queue ? 'success' : 'muted'">
              {{ health?.bindings.queue ? "Bound" : "waitUntil() fallback" }}
            </RinBadge>
          </div>
        </div>
      </RinCard>

      <RinCard variant="elevated" padding="md">
        <h2 class="text-sm font-semibold mb-3">{{ t("admin.enabledModules") }}</h2>
        <div class="flex flex-wrap gap-2">
          <RinBadge
            v-for="(enabled, id) in bootstrap?.site.modules"
            :key="id"
            :tone="enabled ? 'accent' : 'muted'"
          >
            {{ id }}: {{ enabled ? "ON" : "OFF" }}
          </RinBadge>
        </div>
      </RinCard>
    </div>
  </AdminShell>
</template>
