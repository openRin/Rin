<script setup lang="ts">
import type {
  AnalyticsOverviewDTO,
  HealthResponse,
  SiteBootstrapResponse,
} from "@openrin/contracts";
import type { TranslationKey } from "@openrin/i18n";
import { RinBadge, RinCard, RinColumn, RinGrid, RinRow } from "@openrin/ui";
import { computed, onMounted, ref } from "vue";
import { apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { isModuleEnabled } from "../lib/modules.ts";
import { sessionState } from "../lib/session.ts";
import {
  ANALYTICS_INSIGHTS_PLUGIN_ID,
  AnalyticsInsightsPanel,
} from "../plugins/analytics-insights/index.ts";

const { t } = useAdminI18n();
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

const cachedHealth = apiClient.peekHealth();
const cachedBootstrap = apiClient.peekSiteBootstrap();
const cachedOverview = apiClient.peekAnalyticsOverview();

if (cachedHealth) health.value = cachedHealth;
if (cachedBootstrap) bootstrap.value = cachedBootstrap;
if (cachedOverview) overview.value = cachedOverview;
if (cachedHealth && cachedBootstrap) {
  loading.value = false;
}

onMounted(async () => {
  try {
    const [healthRes, siteRes] = await Promise.all([
      apiClient.getHealth(),
      apiClient.getSiteBootstrap(),
    ]);
    health.value = healthRes;
    bootstrap.value = siteRes;

    if (sessionState.user?.role === "admin" && isModuleEnabled("analytics")) {
      try {
        overview.value = await apiClient.getAnalyticsOverview();
      } catch {
        overview.value = null;
      }
    } else {
      overview.value = null;
    }
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <div v-if="loading" class="admin-loading">
    {{ t("common.loading") }}
  </div>

  <RinColumn v-else :gap="6">
    <RinGrid v-if="overview && isModuleEnabled('analytics')" :cols="4" :gap="4">
      <RinCard variant="elevated" padding="md">
        <RinColumn :gap="2" justify="center" class="admin-stat-card-body">
          <span class="rin-text" data-size="xs" data-tone="muted">{{ t("adminDashboard.totalPv") }}</span>
          <div class="admin-stat-value">{{ overview.totalPv }}</div>
        </RinColumn>
      </RinCard>
      <RinCard variant="elevated" padding="md">
        <RinColumn :gap="2" justify="center" class="admin-stat-card-body">
          <span class="rin-text" data-size="xs" data-tone="muted">{{ t("adminDashboard.publishedEntries") }}</span>
          <div class="admin-stat-value">
            {{ overview.publishedEntries }}
            <span class="rin-text" data-size="xs" data-tone="muted" data-weight="normal">/ {{ overview.totalEntries }}</span>
          </div>
        </RinColumn>
      </RinCard>
      <RinCard variant="elevated" padding="md">
        <RinColumn :gap="2" justify="center" class="admin-stat-card-body">
          <span class="rin-text" data-size="xs" data-tone="muted">{{ t("adminDashboard.pendingComments") }}</span>
          <div class="admin-stat-value">{{ overview.pendingComments }}</div>
        </RinColumn>
      </RinCard>
      <RinCard variant="elevated" padding="md">
        <RinColumn :gap="2" justify="center" class="admin-stat-card-body">
          <span class="rin-text" data-size="xs" data-tone="muted">{{ t("adminDashboard.pendingFriends") }}</span>
          <div class="admin-stat-value">{{ overview.pendingFriends }}</div>
        </RinColumn>
      </RinCard>
    </RinGrid>

    <AnalyticsInsightsPanel
      v-if="sessionState.user?.role === 'admin' && isModuleEnabled(ANALYTICS_INSIGHTS_PLUGIN_ID)"
    />

    <RinGrid :cols="2" :gap="4">
      <RinCard variant="elevated" padding="md">
        <RinColumn :gap="2">
          <span class="rin-text" data-size="xs" data-tone="muted">{{ t("admin.systemHealth") }}</span>
          <RinRow :gap="2" align="center">
            <RinBadge :tone="health?.ok ? 'success' : 'warning'">
              {{ health?.ok ? t("adminDashboard.healthy") : t("adminDashboard.degraded") }}
            </RinBadge>
            <span class="rin-text" data-size="xs" data-tone="muted">v{{ health?.version }}</span>
          </RinRow>
        </RinColumn>
      </RinCard>

      <RinCard variant="elevated" padding="md">
        <RinColumn :gap="1">
          <span class="rin-text" data-size="xs" data-tone="muted">{{ t("admin.activeTheme") }}</span>
          <span class="rin-text" data-size="md" data-weight="semibold">{{ activeThemeName }}</span>
          <span class="rin-text" data-size="xs" data-tone="muted">
            {{ t("adminDashboard.registeredThemes", { count: bootstrap?.themes.length ?? 0 }) }}
          </span>
        </RinColumn>
      </RinCard>
    </RinGrid>

    <RinGrid :cols="2" :gap="4">
      <RinCard variant="elevated" padding="md">
        <RinColumn :gap="3">
          <h2 class="rin-text" data-size="sm" data-weight="semibold">{{ t("admin.bindings") }}</h2>
          <RinColumn :gap="2" class="rin-text" data-size="xs">
            <RinRow align="center" justify="between">
              <span>{{ t("adminDashboard.bindingDb") }}</span>
              <RinBadge :tone="health?.bindings.db ? 'success' : 'warning'">
                {{ health?.bindings.db ? t("adminDashboard.connected") : t("adminDashboard.missing") }}
              </RinBadge>
            </RinRow>
            <RinRow align="center" justify="between">
              <span>{{ t("adminDashboard.bindingR2") }}</span>
              <RinBadge :tone="health?.bindings.r2 ? 'success' : 'muted'">
                {{ health?.bindings.r2 ? t("adminDashboard.bound") : t("adminDashboard.s3Fallback") }}
              </RinBadge>
            </RinRow>
            <RinRow align="center" justify="between">
              <span>{{ t("adminDashboard.bindingQueue") }}</span>
              <RinBadge :tone="health?.bindings.queue ? 'success' : 'muted'">
                {{ health?.bindings.queue ? t("adminDashboard.bound") : t("adminDashboard.waitUntilFallback") }}
              </RinBadge>
            </RinRow>
          </RinColumn>
        </RinColumn>
      </RinCard>

      <RinCard variant="elevated" padding="md">
        <RinColumn :gap="3">
          <h2 class="rin-text" data-size="sm" data-weight="semibold">{{ t("admin.enabledModules") }}</h2>
          <RinRow :gap="2" wrap>
            <RinBadge
              v-for="(enabled, id) in bootstrap?.site.modules"
              :key="id"
              :tone="enabled ? 'accent' : 'muted'"
            >
              {{ getModuleLabel(String(id)) }} · {{ enabled ? t("adminDashboard.on") : t("adminDashboard.off") }}
            </RinBadge>
          </RinRow>
        </RinColumn>
      </RinCard>
    </RinGrid>

    <RinCard v-if="overview && overview.topEntries.length > 0" variant="elevated" padding="md">
      <RinColumn :gap="3">
        <h2 class="rin-text" data-size="sm" data-weight="semibold">{{ t("adminDashboard.topEntries") }}</h2>
        <div class="admin-divider-list rin-text" data-size="xs">
          <div
            v-for="item in overview.topEntries"
            :key="item.entryId"
            class="admin-list-row"
            style="padding-block: 0.5rem;"
          >
            <span class="rin-text" data-weight="medium" data-truncate="true">{{ item.title }}</span>
            <span class="rin-text" data-tone="muted" style="flex-shrink: 0;">{{ item.pv }} PV · {{ item.uv }} UV</span>
          </div>
        </div>
      </RinColumn>
    </RinCard>
  </RinColumn>
</template>
