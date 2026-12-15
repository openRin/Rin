<script setup lang="ts">
import type {
  AnalyticsOverviewDTO,
  HealthResponse,
  SiteBootstrapResponse,
  UserDTO,
} from "@rin/contracts";
import type { TranslationKey } from "@rin/i18n";
import { RinBadge, RinCard } from "@rin/ui";
import { computed, onMounted, ref } from "vue";
import AdminShell from "../components/AdminShell.vue";
import { apiClient, IS_DETACHED_ADMIN } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { ensureCurrentUser } from "../lib/session.ts";

const { t } = useAdminI18n();
const user = ref<UserDTO | null>(null);
const health = ref<HealthResponse | null>(null);
const bootstrap = ref<SiteBootstrapResponse | null>(null);
const overview = ref<AnalyticsOverviewDTO | null>(null);
const loading = ref(true);

const activeThemeName = computed(() => {
  const id = bootstrap.value?.site.activeThemeId;
  if (!id) return "";
  const key = `adminThemes.name_${id}` as TranslationKey;
  const translated = t(key);
  return translated !== key ? translated : id;
});

function getModuleLabel(id: string): string {
  const key = `adminModules.mod_${id.replaceAll("-", "_")}` as TranslationKey;
  const translated = t(key);
  return translated !== key ? translated : id;
}

onMounted(async () => {
  try {
    const [currentUser, healthRes, siteRes] = await Promise.all([
      ensureCurrentUser(),
      apiClient.getHealth(),
      apiClient.getSiteBootstrap(),
    ]);
    user.value = currentUser;
    health.value = healthRes;
    bootstrap.value = siteRes;

    if (currentUser?.role === "admin") {
      try {
        overview.value = await apiClient.getAnalyticsOverview();
      } catch {
        overview.value = null;
      }
    }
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
    <div v-if="overview" class="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <RinCard variant="elevated" padding="md">
        <div class="text-xs text-[var(--rin-text-muted)]">{{ t("adminDashboard.totalPv") }}</div>
        <div class="mt-2 text-2xl font-semibold">{{ overview.totalPv }}</div>
      </RinCard>
      <RinCard variant="elevated" padding="md">
        <div class="text-xs text-[var(--rin-text-muted)]">{{ t("adminDashboard.publishedEntries") }}</div>
        <div class="mt-2 text-2xl font-semibold">
          {{ overview.publishedEntries }}
          <span class="text-xs font-normal text-[var(--rin-text-muted)]">/ {{ overview.totalEntries }}</span>
        </div>
      </RinCard>
      <RinCard variant="elevated" padding="md">
        <div class="text-xs text-[var(--rin-text-muted)]">{{ t("adminDashboard.pendingComments") }}</div>
        <div class="mt-2 text-2xl font-semibold">{{ overview.pendingComments }}</div>
      </RinCard>
      <RinCard variant="elevated" padding="md">
        <div class="text-xs text-[var(--rin-text-muted)]">{{ t("adminDashboard.pendingFriends") }}</div>
        <div class="mt-2 text-2xl font-semibold">{{ overview.pendingFriends }}</div>
      </RinCard>
    </div>

    <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <RinCard variant="elevated" padding="md">
        <div class="text-xs text-[var(--rin-text-muted)]">{{ t("admin.systemHealth") }}</div>
        <div class="mt-2 flex items-center gap-2">
          <RinBadge :tone="health?.ok ? 'success' : 'warning'">
            {{ health?.ok ? t("adminDashboard.healthy") : t("adminDashboard.degraded") }}
          </RinBadge>
          <span class="text-xs text-[var(--rin-text-muted)]">v{{ health?.version }}</span>
        </div>
      </RinCard>

      <RinCard variant="elevated" padding="md">
        <div class="text-xs text-[var(--rin-text-muted)]">{{ t("admin.activeTheme") }}</div>
        <div class="mt-2 text-base font-semibold">
          {{ activeThemeName }}
        </div>
        <div class="mt-1 text-xs text-[var(--rin-text-muted)]">
          {{ t("adminDashboard.registeredThemes", { count: bootstrap?.themes.length ?? 0 }) }}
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
            <span>{{ t("adminDashboard.bindingDb") }}</span>
            <RinBadge :tone="health?.bindings.db ? 'success' : 'warning'">
              {{ health?.bindings.db ? t("adminDashboard.connected") : t("adminDashboard.missing") }}
            </RinBadge>
          </div>
          <div class="flex items-center justify-between">
            <span>{{ t("adminDashboard.bindingR2") }}</span>
            <RinBadge :tone="health?.bindings.r2 ? 'success' : 'muted'">
              {{ health?.bindings.r2 ? t("adminDashboard.bound") : t("adminDashboard.s3Fallback") }}
            </RinBadge>
          </div>
          <div class="flex items-center justify-between">
            <span>{{ t("adminDashboard.bindingQueue") }}</span>
            <RinBadge :tone="health?.bindings.queue ? 'success' : 'muted'">
              {{ health?.bindings.queue ? t("adminDashboard.bound") : t("adminDashboard.waitUntilFallback") }}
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
            {{ getModuleLabel(String(id)) }} · {{ enabled ? t("adminDashboard.on") : t("adminDashboard.off") }}
          </RinBadge>
        </div>
      </RinCard>
    </div>

    <RinCard v-if="overview && overview.topEntries.length > 0" variant="elevated" padding="md" class="mt-6">
      <h2 class="text-sm font-semibold mb-3">{{ t("adminDashboard.topEntries") }}</h2>
      <div class="divide-y divide-[var(--rin-border)] text-xs">
        <div
          v-for="item in overview.topEntries"
          :key="item.entryId"
          class="py-2 flex items-center justify-between gap-4"
        >
          <span class="font-medium truncate">{{ item.title }}</span>
          <span class="text-[var(--rin-text-muted)] shrink-0">{{ item.pv }} PV · {{ item.uv }} UV</span>
        </div>
      </div>
    </RinCard>
  </AdminShell>
</template>
