<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { AdminSkeleton } from "@openrin/admin-ui";
import type {
  AnalyticsGranularity,
  AnalyticsGroupBy,
  AnalyticsMetricChartDTO,
  AnalyticsSeriesDTO,
  AnalyticsStorageStatsDTO,
  AnalyticsTimeseriesResponseDTO,
} from "@openrin/blog-core/contracts";
import {
  RinButton,
  RinColumn,
  RinGrid,
  RinPopover,
  RinRow,
  RinSegmented,
  toast,
} from "@openrin/ui";
import { Database, RefreshCw } from "lucide-vue-next";
import { computed, onMounted, ref, watch } from "vue";
import { analyticsInsightsApi } from "./api.ts";
import DashboardChartCard from "./DashboardChartCard.vue";
import {
  type DashboardChart,
  type DashboardChartSeries,
  type DashboardTime,
  formatCompactBytes,
  formatRegionLabel,
  GROUP_BY_KEYS,
  resolveGranularity,
  resolveTimeWindow,
} from "./model.ts";
import TimeRangeControl from "./TimeRangeControl.vue";
import "./styles.less";

const { t, locale } = useAdminI18n();

const time = ref<DashboardTime>("24h");
const groupBy = ref<AnalyticsGroupBy>("metric");
const granularity = ref<AnalyticsGranularity>("auto");
const loading = ref(true);
const refreshing = ref(false);
const compacting = ref(false);
const storageOpen = ref(false);
const storageLoading = ref(false);
const liveStorage = ref<AnalyticsStorageStatsDTO | null>(null);
const data = ref<AnalyticsTimeseriesResponseDTO | null>(null);

const displayStorage = computed<AnalyticsStorageStatsDTO | null>(
  () => liveStorage.value ?? data.value?.storage ?? null,
);

const resolvedWindow = computed(() => resolveTimeWindow(time.value));
const numberFmt = computed(() => new Intl.NumberFormat(locale.value));

const groupOptions = computed(() =>
  GROUP_BY_KEYS.map((value) => ({
    value,
    label: t(
      `adminInsights.group${value.charAt(0).toUpperCase()}${value.slice(1)}` as
        | "adminInsights.groupMetric"
        | "adminInsights.groupPage"
        | "adminInsights.groupRegion"
        | "adminInsights.groupIp",
    ),
  })),
);

const bucketWidthLabel = computed(() => {
  const g = data.value?.granularity ?? "1h";
  const label = t(
    `adminInsights.granularity${g === "auto" ? "Auto" : g}` as
      | "adminInsights.granularityAuto"
      | "adminInsights.granularity5m"
      | "adminInsights.granularity1h"
      | "adminInsights.granularity6h"
      | "adminInsights.granularity1d",
  );
  return t("adminInsights.bucketWidth", { width: label });
});

function formatSeriesLabel(item: AnalyticsSeriesDTO, kind: "visits" | "comments"): string {
  if (item.isOther) return t("adminInsights.otherSeries");
  if (groupBy.value === "metric") {
    return kind === "visits" ? t("adminInsights.visitsTitle") : t("adminInsights.commentsTitle");
  }
  if (groupBy.value === "region") {
    return formatRegionLabel(item.id, locale.value, t("adminInsights.unknownRegion"));
  }
  if (groupBy.value === "ip" && item.id === "unknown") {
    return t("adminInsights.unknownIp");
  }
  return item.label;
}

function toDashboardChart(
  metricChart: AnalyticsMetricChartDTO | undefined,
  timestamps: readonly number[],
  kind: "visits" | "comments",
): DashboardChart {
  if (!metricChart) return { timestamps: [], series: [] };
  const isStacked = groupBy.value !== "metric" || metricChart.series.length > 1;
  const series: DashboardChartSeries[] = metricChart.series.map((item) => ({
    id: item.id,
    name: formatSeriesLabel(item, kind),
    sublabel: item.sublabel,
    values: item.values,
    metric: numberFmt.value.format(item.total),
    stack: isStacked ? kind : undefined,
    isOther: item.isOther,
  }));
  return { timestamps: [...timestamps], series };
}

const visitsChart = computed(() =>
  toDashboardChart(data.value?.visits, data.value?.timestamps ?? [], "visits"),
);
const commentsChart = computed(() =>
  toDashboardChart(data.value?.comments, data.value?.timestamps ?? [], "comments"),
);

const useFullWidthCards = computed(
  () => visitsChart.value.series.length > 4 || commentsChart.value.series.length > 4,
);

async function fetchTimeseries() {
  if (data.value) refreshing.value = true;
  else loading.value = true;
  const win = resolveTimeWindow(time.value);
  const effectiveGranularity = resolveGranularity(time.value, granularity.value);
  if (effectiveGranularity !== granularity.value) {
    granularity.value = effectiveGranularity;
  }
  try {
    const res = await analyticsInsightsApi.getTimeseries({
      startAt: win.startAt,
      endAt: win.endAt,
      granularity: effectiveGranularity,
      groupBy: groupBy.value,
    });
    data.value = res;
    if (storageOpen.value) {
      void refreshStorageStats();
    } else {
      liveStorage.value = null;
    }
  } catch {
    toast.error(t("adminInsights.loadFailed"));
  } finally {
    loading.value = false;
    refreshing.value = false;
  }
}

async function refreshStorageStats() {
  if (storageLoading.value) return;
  storageLoading.value = true;
  try {
    liveStorage.value = await analyticsInsightsApi.getStorage();
  } catch {
    // Keep last known storage summary if live refresh fails transiently.
  } finally {
    storageLoading.value = false;
  }
}

async function handleCompactNow() {
  if (compacting.value) return;
  compacting.value = true;
  try {
    const res = await analyticsInsightsApi.compactStorage();
    liveStorage.value = res.storage;
    if (data.value) {
      data.value = { ...data.value, storage: res.storage };
    }
    toast.success(
      t("adminInsights.storageCompacted", {
        rolled1: res.rolled5mTo1h,
        rolled2: res.rolled1hTo1d,
        pruned: res.prunedExpired + res.foldedTailRows + res.prunedOverflowRows,
      }),
    );
    await fetchTimeseries();
  } catch {
    toast.error(t("adminInsights.compactFailed"));
  } finally {
    compacting.value = false;
  }
}

watch(storageOpen, (open) => {
  if (open) void refreshStorageStats();
});

watch([time, groupBy, granularity], () => {
  void fetchTimeseries();
});

onMounted(() => {
  void fetchTimeseries();
});
</script>

<template>
  <RinColumn :gap="4" class="rin-insights-panel">
    <RinRow align="center" justify="between" :gap="3" wrap>
      <h2 class="rin-text" data-size="sm" data-weight="semibold">
        {{ t("adminInsights.heading") }}
      </h2>

      <RinRow :gap="2" align="center">
        <RinPopover v-model:open="storageOpen" align="end" content-class="rin-insights-storage-popover">
          <template #trigger>
            <RinButton variant="ghost" size="sm">
              <Database :size="14" />
              <span>{{ t("adminInsights.storageButton") }}</span>
            </RinButton>
          </template>
          <RinColumn :gap="3">
            <span class="rin-text" data-size="sm" data-weight="semibold">
              {{ t("adminInsights.storageTitle") }}
            </span>
            <RinColumn :gap="2" class="rin-text" data-size="xs">
              <RinRow align="center" justify="between">
                <span class="rin-text" data-tone="muted">{{ t("adminInsights.storageRows") }}</span>
                <span class="rin-insights-numeric">{{ numberFmt.format(displayStorage?.totalRows ?? 0) }}</span>
              </RinRow>
              <RinRow align="center" justify="between">
                <span class="rin-text" data-tone="muted">{{ t("adminInsights.storageSize") }}</span>
                <span class="rin-insights-numeric">{{ formatCompactBytes(displayStorage?.estimatedBytes ?? 0) }}</span>
              </RinRow>
              <RinRow align="center" justify="between">
                <span class="rin-text" data-tone="muted">{{ t("adminInsights.storageTier5m") }}</span>
                <span class="rin-insights-numeric">{{ numberFmt.format(displayStorage?.tiers.fine5m ?? 0) }}</span>
              </RinRow>
              <RinRow align="center" justify="between">
                <span class="rin-text" data-tone="muted">{{ t("adminInsights.storageTier1h") }}</span>
                <span class="rin-insights-numeric">{{ numberFmt.format(displayStorage?.tiers.hourly1h ?? 0) }}</span>
              </RinRow>
              <RinRow align="center" justify="between">
                <span class="rin-text" data-tone="muted">{{ t("adminInsights.storageTier1d") }}</span>
                <span class="rin-insights-numeric">{{ numberFmt.format(displayStorage?.tiers.daily1d ?? 0) }}</span>
              </RinRow>
              <RinRow v-if="displayStorage?.dictEntries !== undefined" align="center" justify="between">
                <span class="rin-text" data-tone="muted">{{ t("adminInsights.storageDictEntries") }}</span>
                <span class="rin-insights-numeric">{{ numberFmt.format(displayStorage.dictEntries) }}</span>
              </RinRow>
              <RinRow v-if="displayStorage?.rawEvents !== undefined" align="center" justify="between">
                <span class="rin-text" data-tone="muted">{{ t("adminInsights.storageRawEvents") }}</span>
                <span class="rin-insights-numeric">{{ numberFmt.format(displayStorage.rawEvents) }}</span>
              </RinRow>
              <RinRow v-if="(displayStorage?.uncompactedEvents ?? 0) > 0" align="center" justify="between">
                <span class="rin-text" data-tone="muted">{{ t("adminInsights.storagePendingEvents") }}</span>
                <span class="rin-insights-numeric">{{ numberFmt.format(displayStorage?.uncompactedEvents ?? 0) }}</span>
              </RinRow>
              <RinRow align="center" justify="between">
                <span class="rin-text" data-tone="muted">{{ t("adminInsights.storageLastCompact") }}</span>
                <span class="rin-insights-numeric">
                  {{
                    displayStorage?.lastCompactedAt
                      ? new Date(displayStorage.lastCompactedAt).toLocaleString(locale)
                      : t("adminInsights.storageNever")
                  }}
                </span>
              </RinRow>
              <span class="rin-text" data-size="xs" data-tone="muted">
                {{ t("adminInsights.storageAutoSchedule") }}
              </span>
            </RinColumn>
            <RinButton
              variant="secondary"
              size="sm"
              :disabled="compacting"
              @click="handleCompactNow"
            >
              {{ compacting ? t("adminInsights.storageCompacting") : t("adminInsights.storageCompactNow") }}
            </RinButton>
          </RinColumn>
        </RinPopover>

        <RinButton variant="ghost" size="sm" :disabled="refreshing" @click="fetchTimeseries">
          <RefreshCw :size="14" />
          <span>{{ t("adminInsights.refresh") }}</span>
        </RinButton>
      </RinRow>
    </RinRow>

    <TimeRangeControl
      v-model:time="time"
      v-model:granularity="granularity"
      :window="resolvedWindow"
    />

    <RinSegmented
      :model-value="groupBy"
      :options="groupOptions"
      @update:model-value="groupBy = $event as AnalyticsGroupBy"
    />

    <AdminSkeleton
      v-if="loading && !data"
      variant="inline"
      :label="t('common.loading')"
    />

    <RinGrid
      v-else
      :cols="useFullWidthCards ? 1 : 2"
      :gap="4"
      :class="{ 'admin-list-refreshing': refreshing }"
      class="rin-insights-charts-grid"
    >
      <DashboardChartCard
        :title="t('adminInsights.visitsTitle')"
        :total-label="numberFmt.format(data?.visits.total ?? 0)"
        :bucket-label="bucketWidthLabel"
        :chart="visitsChart"
        :has-data="(data?.visits.total ?? 0) > 0"
      />
      <DashboardChartCard
        :title="t('adminInsights.commentsTitle')"
        :total-label="numberFmt.format(data?.comments.total ?? 0)"
        :bucket-label="bucketWidthLabel"
        :chart="commentsChart"
        :has-data="(data?.comments.total ?? 0) > 0"
      />
    </RinGrid>
  </RinColumn>
</template>
