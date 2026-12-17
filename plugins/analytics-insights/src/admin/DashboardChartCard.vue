<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { RinBadge, RinButton, RinCard, RinColumn, RinRow } from "@openrin/ui";
import { computed, ref, watch } from "vue";
import {
  buildInitialHiddenSeries,
  DEFAULT_VISIBLE_SERIES,
  LEGEND_PANEL_THRESHOLD,
} from "./chart-legend.ts";
import { buildChartOption, supportsLogScale } from "./chart-option.ts";
import DashboardChartLegend from "./DashboardChartLegend.vue";
import type { ChartScaleMode, DashboardChart } from "./model.ts";
import { useCanvasChart } from "./use-canvas-chart.ts";

const props = defineProps<{
  title: string;
  totalLabel: string;
  bucketLabel: string;
  chart: DashboardChart;
  hasData: boolean;
}>();

const { t, locale } = useAdminI18n();
const canvasRef = ref<HTMLElement | null>(null);
const hidden = ref<ReadonlySet<string>>(new Set());
const highlightedId = ref<string | null>(null);
const scale = ref<ChartScaleMode>("linear");

const seriesSignature = computed(() => props.chart.series.map((s) => s.id).join("\0"));

watch(
  seriesSignature,
  () => {
    hidden.value = buildInitialHiddenSeries(props.chart.series, DEFAULT_VISIBLE_SERIES);
    highlightedId.value = null;
  },
  { immediate: true },
);

const legendLayout = computed<"inline" | "panel">(() =>
  props.chart.series.length > LEGEND_PANEL_THRESHOLD ? "panel" : "inline",
);

const canUseLog = computed(() => supportsLogScale(props.chart, hidden.value));

const { theme } = useCanvasChart(canvasRef, (currentTheme) => {
  if (!props.hasData) return null;
  return buildChartOption(props.chart, hidden.value, currentTheme, {
    locale: locale.value,
    scale: canUseLog.value ? scale.value : "linear",
    highlightedId: highlightedId.value,
  });
});
</script>

<template>
  <RinCard variant="elevated" padding="md" class="rin-insights-chart-card">
    <RinColumn :gap="3">
      <RinRow align="start" justify="between" :gap="3">
        <RinColumn :gap="1">
          <span class="rin-text" data-size="xs" data-tone="muted">{{ title }}</span>
          <span class="rin-insights-kpi rin-insights-numeric">{{ totalLabel }}</span>
        </RinColumn>

        <RinRow :gap="2" align="center">
          <RinBadge tone="muted">{{ bucketLabel }}</RinBadge>
          <RinButton
            v-if="canUseLog"
            variant="ghost"
            size="sm"
            :title="t('adminInsights.toggleScale')"
            @click="scale = scale === 'linear' ? 'log' : 'linear'"
          >
            {{ scale === "log" ? t("adminInsights.scaleLog") : t("adminInsights.scaleLinear") }}
          </RinButton>
        </RinRow>
      </RinRow>

      <div class="rin-insights-chart-body" :data-layout="legendLayout">
        <div class="rin-insights-canvas-wrap">
          <div ref="canvasRef" class="rin-insights-canvas" />
          <div v-if="!hasData" class="rin-insights-empty">
            <span class="rin-text" data-size="xs" data-tone="muted">
              {{ t("adminInsights.emptyChart") }}
            </span>
          </div>
        </div>

        <DashboardChartLegend
          v-if="chart.series.length > 0"
          :title="title"
          :series="chart.series"
          :hidden="hidden"
          :theme="theme"
          :highlighted-id="highlightedId"
          :layout="legendLayout"
          @update:hidden="hidden = $event"
          @highlight="highlightedId = $event"
        />
      </div>
    </RinColumn>
  </RinCard>
</template>
