<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { AdminSkeleton } from "@openrin/admin-ui";
import type { AnalyticsRecentEventDTO } from "@openrin/blog-core/contracts";
import {
  RinButton,
  RinCard,
  RinColumn,
  RinEmptyState,
  RinInput,
  RinRow,
  RinSegmented,
  toast,
} from "@openrin/ui";
import { ArrowUpRight } from "lucide-vue-next";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { analyticsInsightsApi } from "./api.ts";
import { formatExactTime, formatRefererDisplay, formatRegionLabel } from "./model.ts";

const props = defineProps<{
  refreshSeq: number;
}>();

const { t, locale } = useAdminI18n();

const metricFilter = ref<"all" | "visit" | "comment">("all");
const searchInput = ref("");
const activeSearch = ref("");
const loading = ref(true);
const refreshing = ref(false);
const loadingMore = ref(false);
const loadError = ref(false);
const items = ref<AnalyticsRecentEventDTO[]>([]);
const hasMore = ref(false);
const nextCursor = ref<number | null>(null);
const totalBuffered = ref(0);

const numberFmt = computed(() => new Intl.NumberFormat(locale.value));
const isFiltered = computed(() => Boolean(activeSearch.value) || metricFilter.value !== "all");

const metricOptions = computed(() => [
  { value: "all", label: t("adminInsights.recentFilterAll") },
  { value: "visit", label: t("adminInsights.recentFilterVisit") },
  { value: "comment", label: t("adminInsights.recentFilterComment") },
]);

let searchTimer: ReturnType<typeof setTimeout> | null = null;
let loadSeq = 0;

function clearSearchTimer() {
  if (searchTimer !== null) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }
}

watch(searchInput, (val) => {
  clearSearchTimer();
  searchTimer = setTimeout(() => {
    const trimmed = val.trim();
    if (trimmed !== activeSearch.value) {
      activeSearch.value = trimmed;
    }
  }, 260);
});

async function loadEvents(mode: "reset" | "more") {
  if (mode === "more") {
    if (!hasMore.value || nextCursor.value === null || loadingMore.value) return;
    loadingMore.value = true;
  } else {
    loadError.value = false;
    if (items.value.length > 0) refreshing.value = true;
    else loading.value = true;
  }
  const reqSeq = ++loadSeq;

  try {
    const res = await analyticsInsightsApi.getRecentEvents({
      limit: 50,
      beforeId: mode === "more" ? (nextCursor.value ?? undefined) : undefined,
      metric: metricFilter.value,
      search: activeSearch.value || undefined,
    });
    if (reqSeq !== loadSeq) return;
    if (mode === "more") {
      items.value = [...items.value, ...res.items];
    } else {
      items.value = res.items;
    }
    hasMore.value = res.hasMore;
    nextCursor.value = res.nextCursor;
    totalBuffered.value = res.totalBuffered;
  } catch {
    if (reqSeq !== loadSeq) return;
    if (mode === "reset") {
      loadError.value = true;
      items.value = [];
      hasMore.value = false;
      nextCursor.value = null;
    }
    toast.error(t("adminInsights.recentLoadFailed"));
  } finally {
    if (reqSeq === loadSeq) {
      loading.value = false;
      refreshing.value = false;
      loadingMore.value = false;
    }
  }
}

function resetFilters() {
  clearSearchTimer();
  searchInput.value = "";
  activeSearch.value = "";
  metricFilter.value = "all";
}

function refererMeta(raw: string) {
  return formatRefererDisplay(raw);
}

watch([metricFilter, activeSearch], () => {
  void loadEvents("reset");
});

watch(
  () => props.refreshSeq,
  () => {
    void loadEvents("reset");
  },
);

onMounted(() => {
  void loadEvents("reset");
});

onBeforeUnmount(() => {
  clearSearchTimer();
  loadSeq += 1;
});
</script>

<template>
  <RinColumn :gap="3" class="rin-insights-recent">
    <RinRow align="center" justify="between" :gap="3" wrap class="rin-insights-recent-toolbar">
      <RinRow align="center" :gap="2" wrap>
        <RinSegmented
          role="group"
          :aria-label="t('adminInsights.recentColMetric')"
          :model-value="metricFilter"
          :options="metricOptions"
          @update:model-value="metricFilter = $event as 'all' | 'visit' | 'comment'"
        />
        <div class="rin-insights-recent-search">
          <RinInput
            v-model="searchInput"
            type="search"
            size="sm"
            :clear-label="t('adminInsights.legendClear')"
            :placeholder="t('adminInsights.recentSearchPlaceholder')"
            :aria-label="t('adminInsights.recentSearchPlaceholder')"
          />
        </div>
      </RinRow>

      <span class="rin-text rin-insights-numeric" data-size="xs" data-tone="muted">
        {{ t("adminInsights.recentBuffered", { count: numberFmt.format(totalBuffered) }) }}
      </span>
    </RinRow>

    <AdminSkeleton
      v-if="loading && items.length === 0"
      variant="inline"
      :label="t('common.loading')"
    />

    <RinEmptyState v-else-if="loadError" :title="t('adminInsights.recentLoadFailed')">
      <template #action>
        <RinButton variant="secondary" size="sm" @click="loadEvents('reset')">
          {{ t("adminInsights.refresh") }}
        </RinButton>
      </template>
    </RinEmptyState>

    <RinEmptyState
      v-else-if="items.length === 0"
      :title="isFiltered ? t('adminInsights.recentEmptyFiltered') : t('adminInsights.recentEmpty')"
    >
      <template v-if="isFiltered" #action>
        <RinButton variant="secondary" size="sm" @click="resetFilters">
          {{ t("adminInsights.legendRestore") }}
        </RinButton>
      </template>
    </RinEmptyState>

    <RinCard
      v-else
      variant="elevated"
      padding="none"
      class="rin-insights-recent-card"
      :class="{ 'admin-list-refreshing': refreshing }"
    >
      <div role="table" :aria-label="t('adminInsights.tabRecent')">
        <div role="rowgroup" class="rin-insights-log-head">
          <div role="row" class="rin-insights-log-head-row">
            <span role="columnheader">{{ t("adminInsights.recentColTime") }}</span>
            <span role="columnheader">{{ t("adminInsights.recentColMetric") }}</span>
            <span role="columnheader">{{ t("adminInsights.recentColPage") }}</span>
            <span role="columnheader">{{ t("adminInsights.recentColReferer") }}</span>
            <span role="columnheader">{{ t("adminInsights.recentColRegion") }}</span>
            <span role="columnheader">{{ t("adminInsights.recentColIp") }}</span>
          </div>
        </div>

        <div role="rowgroup" class="rin-insights-log-list">
          <div v-for="item in items" :key="item.id" role="row" class="rin-insights-log-row">
            <span role="cell" class="rin-insights-log-time rin-insights-numeric">
              {{ formatExactTime(item.ts) }}
            </span>

            <span role="cell" class="rin-insights-log-metric" :data-kind="item.metric">
              {{
                item.metric === "comment"
                  ? t("adminInsights.recentFilterComment")
                  : t("adminInsights.recentFilterVisit")
              }}
            </span>

            <div role="cell" class="rin-insights-log-page">
              <span class="rin-insights-log-page-title">{{ item.pageTitle || item.path }}</span>
              <span v-if="item.pageTitle" class="rin-insights-log-page-path">{{ item.path }}</span>
            </div>

            <div role="cell" class="rin-insights-log-referer">
              <a
                v-if="refererMeta(item.referer).kind === 'external' && refererMeta(item.referer).href"
                :href="refererMeta(item.referer).href"
                target="_blank"
                rel="noopener noreferrer"
                class="rin-insights-log-link"
                :title="refererMeta(item.referer).href"
              >
                <span class="rin-insights-log-truncate">{{ refererMeta(item.referer).label }}</span>
                <ArrowUpRight :size="12" aria-hidden="true" />
              </a>
              <span
                v-else-if="refererMeta(item.referer).kind === 'internal'"
                class="rin-insights-log-truncate rin-insights-log-internal"
                :title="item.referer"
              >
                {{ refererMeta(item.referer).label }}
              </span>
              <span v-else class="rin-text" data-size="xs" data-tone="muted">
                {{ t("adminInsights.refererDirect") }}
              </span>
            </div>

            <span role="cell" class="rin-insights-log-region">
              {{ formatRegionLabel(item.region, locale, t("adminInsights.unknownRegion")) }}
            </span>

            <span role="cell" class="rin-insights-log-ip rin-insights-numeric" :title="item.ip">
              {{ item.ip }}
            </span>
          </div>
        </div>
      </div>

      <div v-if="hasMore" class="rin-insights-log-more">
        <RinButton variant="secondary" size="sm" :disabled="loadingMore" @click="loadEvents('more')">
          {{ loadingMore ? t("common.loading") : t("adminInsights.recentLoadMore") }}
        </RinButton>
      </div>
    </RinCard>
  </RinColumn>
</template>
