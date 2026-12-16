<script setup lang="ts">
import type {
  AnalyticsOverviewDTO,
  HealthResponse,
  MirrorStatusDTO,
  SiteBootstrapResponse,
} from "@openrin/contracts";
import type { TranslationKey } from "@openrin/i18n";
import { RinBadge, RinCard, RinColumn, RinGrid, RinRow, toast } from "@openrin/ui";
import { computed, onMounted, ref } from "vue";
import AdminSkeleton from "../components/AdminSkeleton.vue";
import SiteMirrorBanner from "../components/settings/SiteMirrorBanner.vue";
import { apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { isModuleEnabled } from "../lib/modules.ts";
import { RENDER_VERSION } from "../lib/render-version.ts";
import { sessionState } from "../lib/session.ts";
import { toastApiError } from "../lib/ui-utils.ts";
import {
  ANALYTICS_INSIGHTS_PLUGIN_ID,
  AnalyticsInsightsPanel,
} from "../plugins/analytics-insights/index.ts";

const { t } = useAdminI18n();
const health = ref<HealthResponse | null>(null);
const bootstrap = ref<SiteBootstrapResponse | null>(null);
const overview = ref<AnalyticsOverviewDTO | null>(null);
const mirrorStatus = ref<MirrorStatusDTO | null>(null);
const syncingMirror = ref(false);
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

interface BindingStatusRow {
  id: string;
  label: string;
  tone: "success" | "warning" | "muted";
  statusText: string;
}

const bindingRows = computed<BindingStatusRow[]>(() => {
  const b = health.value?.bindings;
  const names = health.value?.bindingNames;
  const boundLabel = (name?: string | null) =>
    name ? `${t("adminDashboard.bound")} · ${name}` : t("adminDashboard.bound");

  return [
    {
      id: "db",
      label: t("adminDashboard.bindingDb"),
      tone: b?.db ? "success" : "warning",
      statusText: b?.db ? t("adminDashboard.connected") : t("adminDashboard.missing"),
    },
    {
      id: "r2",
      label: t("adminDashboard.bindingR2"),
      tone: b?.r2 ? "success" : "muted",
      statusText: b?.r2 ? boundLabel(names?.r2) : t("adminDashboard.s3Fallback"),
    },
    {
      id: "siteMirror",
      label: t("adminDashboard.bindingSiteMirror"),
      tone: b?.siteMirror ? "success" : "muted",
      statusText: b?.siteMirror
        ? boundLabel(names?.siteMirror)
        : t("adminDashboard.siteMirrorFallback"),
    },
    {
      id: "queue",
      label: t("adminDashboard.bindingQueue"),
      tone: b?.queue ? "success" : "muted",
      statusText: b?.queue ? boundLabel(names?.queue) : t("adminDashboard.waitUntilFallback"),
    },
    {
      id: "images",
      label: t("adminDashboard.bindingImages"),
      tone: b?.images ? "success" : "muted",
      statusText: b?.images ? boundLabel(names?.images) : t("adminDashboard.imagesFallback"),
    },
    {
      id: "rateLimiter",
      label: t("adminDashboard.bindingRateLimiter"),
      tone: b?.rateLimiter ? "success" : "muted",
      statusText: b?.rateLimiter
        ? boundLabel(names?.rateLimiter)
        : t("adminDashboard.rateLimiterFallback"),
    },
    {
      id: "ai",
      label: t("adminDashboard.bindingAi"),
      tone: b?.ai ? "success" : "muted",
      statusText: b?.ai ? boundLabel(names?.ai) : t("adminDashboard.aiFallback"),
    },
    {
      id: "analyticsEngine",
      label: t("adminDashboard.bindingAnalyticsEngine"),
      tone: b?.analyticsEngine ? "success" : "muted",
      statusText: b?.analyticsEngine
        ? boundLabel(names?.analyticsEngine)
        : t("adminDashboard.analyticsEngineFallback"),
    },
  ];
});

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

    if (sessionState.user?.role === "admin") {
      const [overviewRes, mirrorRes] = await Promise.all([
        isModuleEnabled("analytics")
          ? apiClient.getAnalyticsOverview().catch(() => null)
          : Promise.resolve(null),
        apiClient.getMirrorStatus().catch(() => null),
      ]);
      overview.value = overviewRes;
      mirrorStatus.value = mirrorRes;
    } else {
      overview.value = null;
      mirrorStatus.value = null;
    }
  } finally {
    loading.value = false;
  }
});

async function handleSyncMirror() {
  syncingMirror.value = true;
  try {
    const res = await apiClient.syncMirror();
    toast.success(
      t("adminSettings.mirrorSynced", { written: res.written, durationMs: res.durationMs }),
    );
    mirrorStatus.value = await apiClient.getMirrorStatus().catch(() => mirrorStatus.value);
  } catch (err) {
    toastApiError(err, t("adminSettings.mirrorSyncFailed"));
  } finally {
    syncingMirror.value = false;
  }
}
</script>

<template>
  <AdminSkeleton v-if="loading" variant="dashboard" />

  <RinColumn v-else :gap="6">
    <SiteMirrorBanner :status="mirrorStatus" :syncing="syncingMirror" @sync="handleSyncMirror" />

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
            <span class="rin-text" data-size="xs" data-tone="muted">
              v{{ health?.version }} · {{ t("adminDashboard.renderEngineVersion", { version: RENDER_VERSION }) }}
            </span>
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
            <RinRow
              v-for="item in bindingRows"
              :key="item.id"
              align="center"
              justify="between"
              :gap="2"
            >
              <span class="rin-text" data-truncate="true">{{ item.label }}</span>
              <RinBadge :tone="item.tone" style="flex-shrink: 0;">
                {{ item.statusText }}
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
