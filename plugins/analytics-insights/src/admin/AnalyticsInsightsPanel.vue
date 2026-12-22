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
import { RinButton, RinColumn, RinGrid, RinRow, RinSegmented, toast } from "@openrin/ui";
import { RefreshCw } from "lucide-vue-next";
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { analyticsInsightsApi } from "./api.ts";
import DashboardChartCard from "./DashboardChartCard.vue";
import {
  type DashboardChart,
  type DashboardChartSeries,
  type DashboardTime,
  formatRegionLabel,
  GROUP_BY_KEYS,
  resolveGranularity,
  resolveTimeWindow,
} from "./model.ts";
import StorageStatusPopover from "./StorageStatusPopover.vue";
import TimeRangeControl from "./TimeRangeControl.vue";
import "./styles.less";

const RecentVisitsView = defineAsyncComponent(() => import("./RecentVisitsView.vue"));

const { t, locale } = useAdminI18n();

const activeTab = ref<"charts" | "recent">("charts");
const refreshSeq = ref(0);
const time = ref<DashboardTime>("24h");
const groupBy = ref<AnalyticsGroupBy>("metric");
const granularity = ref<AnalyticsGranularity>("auto");
const loading = ref(true);
const refreshing = ref(false);
const data = ref<AnalyticsTimeseriesResponseDTO | null>(null);

const resolvedWindow = computed(() => resolveTimeWindow(time.value));
const numberFmt = computed(() => new Intl.NumberFormat(locale.value));

const tabOptions = computed(() => [
  { value: "charts", label: t("adminInsights.tabCharts") },
  { value: "recent", label: t("adminInsights.tabRecent") },
]);

const groupOptions = computed(() =>
  GROUP_BY_KEYS.map((value) => ({
    value,
    label: t(
      `adminInsights.group${value.charAt(0).toUpperCase()}${value.slice(1)}` as
        | "adminInsights.groupMetric"
        | "adminInsights.groupPage"
        | "adminInsights.groupReferer"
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
  if (groupBy.value === "referer") {
    if (item.id === "direct") return t("adminInsights.refererDirect");
    if (item.id === "internal") return t("adminInsights.refererInternal");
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

let fetchSeq = 0;

async function fetchTimeseries() {
  const reqSeq = ++fetchSeq;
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
    if (reqSeq !== fetchSeq) return;
    data.value = res;
    refreshSeq.value += 1;
  } catch {
    if (reqSeq !== fetchSeq) return;
    toast.error(t("adminInsights.loadFailed"));
  } finally {
    if (reqSeq === fetchSeq) {
      loading.value = false;
      refreshing.value = false;
    }
  }
}

function handleCompacted(storage: AnalyticsStorageStatsDTO) {
  if (data.value) {
    data.value = { ...data.value, storage };
  }
  void fetchTimeseries();
}

function handleRefresh() {
  if (activeTab.value === "charts") {
    void fetchTimeseries();
  } else {
    refreshSeq.value += 1;
  }
}

watch([time, groupBy, granularity], () => {
  void fetchTimeseries();
});

onMounted(() => {
  void fetchTimeseries();
});

onBeforeUnmount(() => {
  fetchSeq += 1;
});
</script>

<template>
  <RinColumn :gap="4" class="rin-insights-panel">
    <RinRow align="center" justify="between" :gap="3" wrap>
      <RinRow align="center" :gap="3" wrap>
        <h2 class="rin-text" data-size="sm" data-weight="semibold">
          {{ t("adminInsights.heading") }}
        </h2>
        <RinSegmented
          :aria-label="t('adminInsights.heading')"
          :model-value="activeTab"
          :options="tabOptions"
          @update:model-value="activeTab = $event as 'charts' | 'recent'"
        />
      </RinRow>

      <RinRow :gap="2" align="center">
        <StorageStatusPopover
          :fallback-storage="data?.storage ?? null"
          :refresh-seq="refreshSeq"
          @compacted="handleCompacted"
        />

        <RinButton variant="ghost" size="sm" :disabled="refreshing" @click="handleRefresh">
          <RefreshCw :size="14" />
          <span>{{ t("adminInsights.refresh") }}</span>
        </RinButton>
      </RinRow>
    </RinRow>

    <RecentVisitsView v-if="activeTab === 'recent'" :refresh-seq="refreshSeq" />

    <template v-else>
      <TimeRangeControl
        v-model:time="time"
        v-model:granularity="granularity"
        :window="resolvedWindow"
      />

      <RinSegmented
        role="group"
        :aria-label="t('adminInsights.heading')"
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
    </template>
  </RinColumn>
</template>
