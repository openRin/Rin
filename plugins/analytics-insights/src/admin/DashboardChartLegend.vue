<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { RinButton, RinInput, RinRow } from "@openrin/ui";
import { computed, ref, watch } from "vue";
import {
  buildInitialHiddenSeries,
  clearChartSeries,
  countVisibleSeries,
  DEFAULT_VISIBLE_SERIES,
  filterLegendSeries,
  LEGEND_SEARCH_THRESHOLD,
  selectAllChartSeries,
  soloChartSeries,
} from "./chart-legend.ts";
import { type ChartTheme, chartSeriesColor } from "./chart-scale.ts";
import { type DashboardChartSeries, toggleChartSeries } from "./model.ts";

const props = withDefaults(
  defineProps<{
    title: string;
    series: DashboardChartSeries[];
    hidden: ReadonlySet<string>;
    theme: ChartTheme;
    highlightedId?: string | null;
    layout: "inline" | "panel";
    defaultLimit?: number;
  }>(),
  { defaultLimit: DEFAULT_VISIBLE_SERIES },
);

const emit = defineEmits<{
  "update:hidden": [hidden: ReadonlySet<string>];
  highlight: [id: string | null];
}>();

const { t } = useAdminI18n();
const query = ref("");

const showSearch = computed(
  () => props.layout === "panel" && props.series.length > LEGEND_SEARCH_THRESHOLD,
);
const legendSeries = computed(() =>
  showSearch.value ? filterLegendSeries(props.series, query.value) : props.series,
);
const colors = computed(
  () =>
    new Map(props.series.map((item, idx) => [item.id, chartSeriesColor(props.theme, item, idx)])),
);
const selectedCount = computed(() => countVisibleSeries(props.series, props.hidden));
const allSelected = computed(() => selectedCount.value === props.series.length);
const soloId = computed(() =>
  selectedCount.value === 1 ? props.series.find(({ id }) => !props.hidden.has(id))?.id : undefined,
);

watch(showSearch, (shown) => {
  if (!shown) query.value = "";
});

function toggleAll() {
  emit(
    "update:hidden",
    allSelected.value ? clearChartSeries(props.series) : selectAllChartSeries(),
  );
}

function toggleSolo(id: string) {
  emit("update:hidden", soloChartSeries(props.series, props.hidden, id, props.defaultLimit));
}

function leaveRow(event: FocusEvent) {
  if (
    event.currentTarget instanceof HTMLElement &&
    event.relatedTarget instanceof Node &&
    event.currentTarget.contains(event.relatedTarget)
  ) {
    return;
  }
  emit("highlight", null);
}
</script>

<template>
  <div class="rin-insights-legend" :data-layout="layout" role="group" :aria-label="title">
    <RinRow v-if="layout === 'panel'" align="center" justify="between" :gap="1">
      <span class="rin-text rin-insights-numeric" data-size="xs" data-tone="muted">
        {{ t("adminInsights.legendSelected", { count: selectedCount, total: series.length }) }}
      </span>
      <RinRow align="center" :gap="1">
        <RinButton
          v-if="series.length > defaultLimit"
          variant="ghost"
          size="sm"
          @click="emit('update:hidden', buildInitialHiddenSeries(series, defaultLimit))"
        >
          {{ t("adminInsights.legendTopN", { count: defaultLimit }) }}
        </RinButton>
        <RinButton v-if="series.length" variant="ghost" size="sm" @click="toggleAll">
          {{ allSelected ? t("adminInsights.legendClear") : t("adminInsights.legendSelectAll") }}
        </RinButton>
      </RinRow>
    </RinRow>

    <RinInput
      v-if="showSearch"
      v-model="query"
      type="search"
      :placeholder="t('adminInsights.legendSearch')"
      :aria-label="t('adminInsights.legendSearch')"
    />

    <p v-if="showSearch && legendSeries.length === 0" class="rin-text" data-size="xs" data-tone="muted">
      {{ t("adminInsights.legendEmpty") }}
    </p>

    <ul v-else-if="legendSeries.length" class="rin-insights-legend-list" role="list">
      <li
        v-for="item in legendSeries"
        :key="item.id"
        class="rin-insights-legend-row"
        :data-highlighted="highlightedId === item.id"
        @mouseenter="emit('highlight', item.id)"
        @mouseleave="emit('highlight', null)"
        @focusin="emit('highlight', item.id)"
        @focusout="leaveRow"
      >
        <button
          type="button"
          class="rin-insights-legend-item"
          :aria-pressed="!hidden.has(item.id)"
          :title="item.sublabel ? `${item.name} (${item.sublabel})` : item.name"
          @click="emit('update:hidden', toggleChartSeries(hidden, item.id))"
          @dblclick="layout === 'panel' && toggleSolo(item.id)"
        >
          <span
            class="rin-insights-legend-swatch"
            :style="{ backgroundColor: colors.get(item.id) }"
            aria-hidden="true"
          />
          <span class="rin-insights-legend-label">{{ item.name }}</span>
          <span v-if="item.metric" class="rin-insights-numeric rin-insights-legend-val">
            {{ item.metric }}
          </span>
        </button>

        <button
          v-if="layout === 'panel'"
          type="button"
          class="rin-insights-legend-solo"
          :data-active="soloId === item.id"
          @click="toggleSolo(item.id)"
        >
          {{ soloId === item.id ? t("adminInsights.legendRestore") : t("adminInsights.legendSolo") }}
        </button>
      </li>
    </ul>
  </div>
</template>
