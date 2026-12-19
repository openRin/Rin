<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import type { AnalyticsGranularity } from "@openrin/blog-core/contracts";
import { RinPopover, RinRow, RinSegmented, RinSelect, type RinSelectOption } from "@openrin/ui";
import { Calendar } from "lucide-vue-next";
import { computed, defineAsyncComponent, ref } from "vue";
import {
  type DashboardTime,
  formatExactTime,
  GRANULARITY_KEYS,
  isGranularityAvailable,
  resolveTimeWindow,
  TIME_PRESET_KEYS,
  type TimePresetKey,
  type TimeWindow,
} from "./model.ts";

const DualCalendarPicker = defineAsyncComponent(() => import("./DualCalendarPicker.vue"));

const props = defineProps<{
  time: DashboardTime;
  granularity: AnalyticsGranularity;
  window: TimeWindow;
}>();

const emit = defineEmits<{
  "update:time": [value: DashboardTime];
  "update:granularity": [value: AnalyticsGranularity];
}>();

const { t } = useAdminI18n();
const popoverOpen = ref(false);

const presetItems = computed(() =>
  TIME_PRESET_KEYS.map((key) => ({
    key,
    label: t(
      `adminInsights.preset${key}` as
        | "adminInsights.preset1h"
        | "adminInsights.preset24h"
        | "adminInsights.preset7d"
        | "adminInsights.preset30d",
    ),
  })),
);

const exactRangeText = computed(() => {
  const current = typeof props.time === "string" ? props.window : props.time;
  return `${formatExactTime(current.startAt)} ~ ${formatExactTime(current.endAt)}`;
});

const granularitySelectOptions = computed<RinSelectOption[]>(() =>
  GRANULARITY_KEYS.map((key) => ({
    value: key,
    label: t(
      `adminInsights.granularity${key === "auto" ? "Auto" : key}` as
        | "adminInsights.granularityAuto"
        | "adminInsights.granularity5m"
        | "adminInsights.granularity1h"
        | "adminInsights.granularity6h"
        | "adminInsights.granularity1d",
    ),
    disabled: !isGranularityAvailable(props.time, key),
  })),
);

function selectPreset(preset: TimePresetKey) {
  popoverOpen.value = false;
  emit("update:time", preset);
}

function applyCustomWindow(window: TimeWindow) {
  popoverOpen.value = false;
  emit("update:time", window);
}
</script>

<template>
  <RinRow :gap="2" align="center" wrap class="rin-insights-time-controls">
    <RinSegmented
      :model-value="typeof time === 'string' ? time : ''"
      :options="presetItems.map((p) => ({ value: p.key, label: p.label }))"
      role="group"
      :aria-label="t('adminInsights.rangeButtonLabel')"
      @update:model-value="selectPreset($event as TimePresetKey)"
    />

    <RinPopover v-model:open="popoverOpen" align="start" content-class="rin-insights-range-popover">
      <template #trigger>
        <button
          type="button"
          class="rin-insights-range-trigger"
          :data-active="typeof time !== 'string' || popoverOpen"
          :aria-label="t('adminInsights.rangeButtonLabel')"
        >
          <span class="rin-insights-range-text">{{ exactRangeText }}</span>
          <Calendar :size="14" />
        </button>
      </template>
      <DualCalendarPicker
        v-if="popoverOpen"
        :open="popoverOpen"
        :window="typeof time === 'string' ? resolveTimeWindow(time) : time"
        @apply="applyCustomWindow"
      />
    </RinPopover>

    <div class="rin-insights-granularity">
      <RinSelect
        size="sm"
        :model-value="granularity"
        :options="granularitySelectOptions"
        :aria-label="t('adminInsights.granularityLabel')"
        @update:model-value="emit('update:granularity', $event as AnalyticsGranularity)"
      />
    </div>
  </RinRow>
</template>
