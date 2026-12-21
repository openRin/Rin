<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { RinButton, RinCard, RinColumn, RinRow } from "@openrin/ui";
import { computed, ref, watch } from "vue";
import {
  buildInitialHiddenSeries,
  DEFAULT_VISIBLE_SERIES,
  LEGEND_PANEL_THRESHOLD,
} from "./chart-legend.ts";
import { supportsLogScale } from "./chart-scale.ts";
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
const wrapRef = ref<HTMLElement | null>(null);
const canvasRef = ref<HTMLCanvasElement | null>(null);
const tooltipRef = ref<HTMLElement | null>(null);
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

const { theme, tooltip, tooltipPos, handlePointer, clearHover } = useCanvasChart(
  canvasRef,
  wrapRef,
  tooltipRef,
  () => ({
    chart: props.chart,
    hidden: hidden.value,
    locale: locale.value,
    scale: canUseLog.value ? scale.value : "linear",
    highlightedId: highlightedId.value,
    hasData: props.hasData,
  }),
);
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
          <span class="rin-text" data-size="xs" data-tone="muted">{{ bucketLabel }}</span>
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
        <div ref="wrapRef" class="rin-insights-canvas-wrap">
          <canvas
            ref="canvasRef"
            class="rin-insights-canvas"
            role="img"
            :aria-label="title"
            @pointermove="handlePointer"
            @pointerdown="handlePointer"
            @pointerleave="clearHover"
          />
          <div v-if="!hasData" class="rin-insights-empty">
            <span class="rin-text" data-size="xs" data-tone="muted">{{ t("adminInsights.emptyChart") }}</span>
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

    <Teleport to="body">
      <RinCard
        v-if="tooltip"
        ref="tooltipRef"
        padding="sm"
        class="rin-insights-tooltip"
        :style="{ left: `${tooltipPos.left}px`, top: `${tooltipPos.top}px` }"
        aria-hidden="true"
      >
        <RinRow align="center" justify="between" :gap="3" class="rin-insights-tooltip-head rin-insights-numeric">
          <span>{{ tooltip.timeLabel }}</span>
          <span v-if="tooltip.totalLabel" class="rin-text" data-size="xs" data-tone="muted">{{ tooltip.totalLabel }}</span>
        </RinRow>
        <RinColumn :gap="1">
          <RinRow
            v-for="row in tooltip.rows"
            :key="row.id"
            align="center"
            justify="between"
            :gap="3"
            class="rin-insights-tooltip-row"
            :data-selected="row.selected"
          >
            <RinRow align="center" :gap="1" class="rin-insights-tooltip-series">
              <span class="rin-insights-tooltip-dot" :style="{ backgroundColor: row.color }" />
              <span class="rin-insights-tooltip-name">{{ row.name }}</span>
            </RinRow>
            <span class="rin-insights-tooltip-val rin-insights-numeric">{{ row.formattedValue }}</span>
          </RinRow>
        </RinColumn>
      </RinCard>
    </Teleport>
  </RinCard>
</template>
