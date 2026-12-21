<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { RinButton, RinCard, RinColumn, RinRow } from "@openrin/ui";
import { Maximize2, Minimize2 } from "lucide-vue-next";
import { computed, onBeforeUnmount, ref, watch } from "vue";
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
const expanded = ref(false);
let savedBodyOverflow: string | null = null;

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

function restoreBodyScroll() {
  if (typeof document === "undefined" || savedBodyOverflow === null) return;
  document.body.style.overflow = savedBodyOverflow;
  savedBodyOverflow = null;
}

function handleFullscreenKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && expanded.value) {
    expanded.value = false;
  }
}

function toggleFullscreen() {
  clearHover();
  expanded.value = !expanded.value;
}

function closeFullscreen() {
  if (!expanded.value) return;
  clearHover();
  expanded.value = false;
}

watch(expanded, (isOpen) => {
  clearHover();
  if (typeof document === "undefined" || typeof window === "undefined") return;
  if (isOpen) {
    savedBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", handleFullscreenKeydown);
  } else {
    restoreBodyScroll();
    window.removeEventListener("keydown", handleFullscreenKeydown);
  }
});

onBeforeUnmount(() => {
  restoreBodyScroll();
  if (typeof window !== "undefined") {
    window.removeEventListener("keydown", handleFullscreenKeydown);
  }
});
</script>

<template>
  <Teleport to="body" :disabled="!expanded">
    <div
      :class="expanded ? 'rin-insights-fullscreen-overlay' : 'rin-insights-chart-shell'"
      @click.self="closeFullscreen"
    >
      <RinCard
        variant="elevated"
        padding="md"
        class="rin-insights-chart-card"
        :data-fullscreen="expanded ? 'true' : undefined"
        :role="expanded ? 'dialog' : undefined"
        :aria-modal="expanded ? 'true' : undefined"
        :aria-label="expanded ? title : undefined"
      >
        <RinColumn :gap="3" class="rin-insights-chart-inner">
          <RinRow align="start" justify="between" :gap="3">
            <RinColumn :gap="1">
              <span class="rin-text" data-size="xs" data-tone="muted">{{ title }}</span>
              <span class="rin-insights-kpi rin-insights-numeric">{{ totalLabel }}</span>
            </RinColumn>

            <RinRow :gap="2" align="center" class="rin-insights-chart-actions">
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
              <RinButton
                variant="ghost"
                size="sm"
                :title="expanded ? t('adminInsights.exitFullscreen') : t('adminInsights.enterFullscreen')"
                :aria-label="expanded ? t('adminInsights.exitFullscreen') : t('adminInsights.enterFullscreen')"
                :aria-pressed="expanded"
                @click="toggleFullscreen"
              >
                <Minimize2 v-if="expanded" :size="14" />
                <Maximize2 v-else :size="14" />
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
    </div>
  </Teleport>
</template>
