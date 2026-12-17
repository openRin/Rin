<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { RinButton, RinInput, RinRow } from "@openrin/ui";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-vue-next";
import { computed, ref, watch } from "vue";
import {
  buildCalendarMonths,
  calendarMonth,
  formatExactTime,
  formatLocalInput,
  type TimeWindow,
  validateTimeWindow,
} from "./model.ts";

const props = defineProps<{
  open: boolean;
  window: TimeWindow;
}>();

const emit = defineEmits<{
  apply: [window: TimeWindow];
}>();

const { t, locale } = useAdminI18n();

const editTime = ref(false);
const draftStart = ref("");
const draftEnd = ref("");
const lastMonth = ref(calendarMonth(new Date()));
const rangeAnchor = ref<Date | null>(null);
const hoveredDate = ref<Date | null>(null);
const rangeError = ref("");

function startOfDay(date: Date): Date {
  const day = new Date(date);
  day.setHours(0, 0, 0, 0);
  return day;
}

function sameDay(a: Date | null, b: Date | null): boolean {
  return (
    a !== null &&
    b !== null &&
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function endOfClampedDay(day: Date, now: Date): Date {
  const end = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 23, 59, 59);
  return end > now ? now : end;
}

function syncFromWindow() {
  editTime.value = false;
  rangeAnchor.value = null;
  hoveredDate.value = null;
  rangeError.value = "";
  draftStart.value = formatLocalInput(props.window.startAt);
  draftEnd.value = formatLocalInput(props.window.endAt);
  const endMonth = calendarMonth(new Date(props.window.endAt * 1000));
  const currentMonth = calendarMonth(new Date());
  lastMonth.value = endMonth.getTime() > currentMonth.getTime() ? currentMonth : endMonth;
}

watch(
  () => [props.open, props.window.startAt, props.window.endAt],
  ([isOpen]) => {
    if (isOpen) syncFromWindow();
  },
  { immediate: true },
);

const monthFormatter = computed(
  () => new Intl.DateTimeFormat(locale.value, { year: "numeric", month: "long" }),
);

const weekdays = computed(() => {
  const fmt = new Intl.DateTimeFormat(locale.value, { weekday: "narrow" });
  const baseSunday = new Date(2026, 0, 4); // Sunday
  return Array.from({ length: 7 }, (_, idx) => {
    const d = new Date(baseSunday);
    d.setDate(baseSunday.getDate() + idx);
    return fmt.format(d);
  });
});

const today = computed(() => startOfDay(new Date()));
const months = computed(() => buildCalendarMonths(lastMonth.value, today.value));
const currentMonth = computed(() => calendarMonth(new Date()));
const canNextMonth = computed(() => lastMonth.value < currentMonth.value);

const previewRange = computed<[Date, Date] | null>(() => {
  if (rangeAnchor.value) {
    const target = hoveredDate.value ?? rangeAnchor.value;
    return rangeAnchor.value <= target ? [rangeAnchor.value, target] : [target, rangeAnchor.value];
  }
  const parsedStart = draftStart.value ? new Date(draftStart.value) : null;
  const parsedEnd = draftEnd.value ? new Date(draftEnd.value) : null;
  if (
    !parsedStart ||
    !parsedEnd ||
    Number.isNaN(parsedStart.getTime()) ||
    Number.isNaN(parsedEnd.getTime())
  ) {
    return null;
  }
  const s = startOfDay(parsedStart);
  const e = startOfDay(parsedEnd);
  return s <= e ? [s, e] : [e, s];
});

const previewSummary = computed(() => {
  if (draftStart.value && draftEnd.value) {
    return `${draftStart.value.replace("T", " ")} ~ ${draftEnd.value.replace("T", " ")}`;
  }
  return `${formatExactTime(props.window.startAt)} ~ ${formatExactTime(props.window.endAt)}`;
});

function shiftMonth(offset: number) {
  const next = calendarMonth(lastMonth.value, offset);
  lastMonth.value = next.getTime() > currentMonth.value.getTime() ? currentMonth.value : next;
}

function pickDate(day: Date) {
  rangeError.value = "";
  const picked = startOfDay(day);
  if (!rangeAnchor.value) {
    rangeAnchor.value = picked;
    hoveredDate.value = picked;
    draftStart.value = formatLocalInput(picked.getTime() / 1000);
    draftEnd.value = formatLocalInput(endOfClampedDay(picked, new Date()).getTime() / 1000);
    return;
  }
  const [from, to] =
    rangeAnchor.value <= picked ? [rangeAnchor.value, picked] : [picked, rangeAnchor.value];
  rangeAnchor.value = null;
  hoveredDate.value = null;
  draftStart.value = formatLocalInput(from.getTime() / 1000);
  draftEnd.value = formatLocalInput(endOfClampedDay(to, new Date()).getTime() / 1000);
}

function dayState(date: Date, disabled: boolean) {
  if (disabled) return "disabled";
  const range = previewRange.value;
  if (!range) return "idle";
  const [start, end] = range;
  if (sameDay(date, start) || sameDay(date, end)) return "selected";
  if (date > start && date < end) return "in-range";
  return "idle";
}

function submitCustomRange() {
  const result = validateTimeWindow(draftStart.value, draftEnd.value);
  if ("errorKey" in result) {
    rangeError.value = t(`adminInsights.${result.errorKey}`);
    return;
  }
  rangeError.value = "";
  emit("apply", result.window);
}
</script>

<template>
  <div class="rin-insights-calendar">
    <div class="rin-insights-calendar-summary">
      {{ previewSummary }}
    </div>

    <div v-if="!editTime" class="rin-insights-months">
      <section
        v-for="(month, idx) in months"
        :key="month.month.getTime()"
        class="rin-insights-month"
        :class="{ 'rin-insights-month-extra': idx === 0 }"
      >
        <div class="rin-insights-month-head">
          <div class="rin-insights-month-nav">
            <button
              type="button"
              class="rin-insights-nav-btn"
              :aria-label="t('adminInsights.prevYear')"
              @click="shiftMonth(-12)"
            >
              <ChevronsLeft :size="14" />
            </button>
            <button
              type="button"
              class="rin-insights-nav-btn"
              :aria-label="t('adminInsights.prevMonth')"
              @click="shiftMonth(-1)"
            >
              <ChevronLeft :size="14" />
            </button>
          </div>
          <span class="rin-insights-month-title">{{ monthFormatter.format(month.month) }}</span>
          <div class="rin-insights-month-nav">
            <button
              type="button"
              class="rin-insights-nav-btn"
              :aria-label="t('adminInsights.nextMonth')"
              :disabled="!canNextMonth"
              @click="shiftMonth(1)"
            >
              <ChevronRight :size="14" />
            </button>
            <button
              type="button"
              class="rin-insights-nav-btn"
              :aria-label="t('adminInsights.nextYear')"
              :disabled="!canNextMonth"
              @click="shiftMonth(12)"
            >
              <ChevronsRight :size="14" />
            </button>
          </div>
        </div>

        <div class="rin-insights-weekdays" aria-hidden="true">
          <span v-for="weekday in weekdays" :key="weekday">{{ weekday }}</span>
        </div>

        <div class="rin-insights-days">
          <button
            v-for="cell in month.days"
            :key="cell.date.getTime()"
            type="button"
            class="rin-insights-day"
            :data-state="dayState(cell.date, cell.disabled)"
            :data-muted="!cell.inMonth"
            :disabled="cell.disabled"
            @mouseenter="rangeAnchor && !cell.disabled && (hoveredDate = cell.date)"
            @click="pickDate(cell.date)"
          >
            {{ cell.date.getDate() }}
          </button>
        </div>
      </section>
    </div>

    <div v-else class="rin-insights-time-inputs">
      <label class="rin-insights-time-field">
        <span class="rin-text" data-size="xs" data-tone="muted">{{ t("adminInsights.startTime") }}</span>
        <RinInput v-model="draftStart" type="datetime-local" step="1" />
      </label>
      <label class="rin-insights-time-field">
        <span class="rin-text" data-size="xs" data-tone="muted">{{ t("adminInsights.endTime") }}</span>
        <RinInput v-model="draftEnd" type="datetime-local" step="1" />
      </label>
    </div>

    <p v-if="rangeError" class="rin-text rin-insights-error" data-size="xs" role="alert">
      {{ rangeError }}
    </p>

    <RinRow align="center" justify="between" class="rin-insights-calendar-foot">
      <RinButton variant="ghost" size="sm" @click="editTime = !editTime">
        {{ editTime ? t("adminInsights.selectDate") : t("adminInsights.selectTime") }}
      </RinButton>
      <RinButton variant="primary" size="sm" @click="submitCustomRange">
        {{ t("adminInsights.confirm") }}
      </RinButton>
    </RinRow>
  </div>
</template>
