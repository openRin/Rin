<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import type { AnalyticsStorageStatsDTO } from "@openrin/blog-core/contracts";
import { RinButton, RinColumn, RinPopover, RinRow, toast } from "@openrin/ui";
import { Database } from "lucide-vue-next";
import { computed, ref, watch } from "vue";
import { analyticsInsightsApi } from "./api.ts";
import { formatCompactBytes } from "./model.ts";

const props = defineProps<{
  fallbackStorage: AnalyticsStorageStatsDTO | null;
  refreshSeq: number;
}>();

const emit = defineEmits<{
  compacted: [storage: AnalyticsStorageStatsDTO];
}>();

const { t, locale } = useAdminI18n();
const open = ref(false);
const compacting = ref(false);
const loading = ref(false);
const loadError = ref(false);
const liveStorage = ref<AnalyticsStorageStatsDTO | null>(null);

const numberFmt = computed(() => new Intl.NumberFormat(locale.value));
const storage = computed<AnalyticsStorageStatsDTO | null>(
  () => liveStorage.value ?? props.fallbackStorage,
);

async function refreshStorage() {
  if (loading.value) return;
  loading.value = true;
  loadError.value = false;
  try {
    liveStorage.value = await analyticsInsightsApi.getStorage();
  } catch {
    loadError.value = true;
  } finally {
    loading.value = false;
  }
}

async function handleCompactNow() {
  if (compacting.value) return;
  compacting.value = true;
  try {
    const res = await analyticsInsightsApi.compactStorage();
    liveStorage.value = res.storage;
    emit("compacted", res.storage);
    toast.success(
      t("adminInsights.storageCompacted", {
        rolled1: res.rolled5mTo1h,
        rolled2: res.rolled1hTo1d,
        pruned: res.prunedExpired + res.foldedTailRows + res.prunedOverflowRows,
      }),
    );
  } catch {
    toast.error(t("adminInsights.compactFailed"));
  } finally {
    compacting.value = false;
  }
}

watch(open, (isOpen) => {
  if (isOpen) void refreshStorage();
});

watch(
  () => props.refreshSeq,
  () => {
    if (open.value) void refreshStorage();
    else liveStorage.value = null;
  },
);
</script>

<template>
  <RinPopover v-model:open="open" align="end" content-class="rin-insights-storage-popover">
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
        <RinRow align="center" justify="between" :gap="2" wrap>
          <span class="rin-text" data-tone="muted">{{ t("adminInsights.storageRows") }}</span>
          <span class="rin-insights-numeric rin-insights-storage-val">{{ numberFmt.format(storage?.totalRows ?? 0) }}</span>
        </RinRow>
        <RinRow align="center" justify="between" :gap="2" wrap>
          <span class="rin-text" data-tone="muted">{{ t("adminInsights.storageSize") }}</span>
          <span class="rin-insights-numeric rin-insights-storage-val">{{ formatCompactBytes(storage?.estimatedBytes ?? 0) }}</span>
        </RinRow>
        <RinRow align="center" justify="between" :gap="2" wrap>
          <span class="rin-text" data-tone="muted">{{ t("adminInsights.storageTier5m") }}</span>
          <span class="rin-insights-numeric rin-insights-storage-val">{{ numberFmt.format(storage?.tiers.fine5m ?? 0) }}</span>
        </RinRow>
        <RinRow align="center" justify="between" :gap="2" wrap>
          <span class="rin-text" data-tone="muted">{{ t("adminInsights.storageTier1h") }}</span>
          <span class="rin-insights-numeric rin-insights-storage-val">{{ numberFmt.format(storage?.tiers.hourly1h ?? 0) }}</span>
        </RinRow>
        <RinRow align="center" justify="between" :gap="2" wrap>
          <span class="rin-text" data-tone="muted">{{ t("adminInsights.storageTier1d") }}</span>
          <span class="rin-insights-numeric rin-insights-storage-val">{{ numberFmt.format(storage?.tiers.daily1d ?? 0) }}</span>
        </RinRow>
        <RinRow v-if="storage?.dictEntries !== undefined" align="center" justify="between" :gap="2" wrap>
          <span class="rin-text" data-tone="muted">{{ t("adminInsights.storageDictEntries") }}</span>
          <span class="rin-insights-numeric rin-insights-storage-val">{{ numberFmt.format(storage.dictEntries) }}</span>
        </RinRow>
        <RinRow v-if="storage?.rawEvents !== undefined" align="center" justify="between" :gap="2" wrap>
          <span class="rin-text" data-tone="muted">{{ t("adminInsights.storageRawEvents") }}</span>
          <span class="rin-insights-numeric rin-insights-storage-val">{{ numberFmt.format(storage.rawEvents) }}</span>
        </RinRow>
        <RinRow v-if="(storage?.uncompactedEvents ?? 0) > 0" align="center" justify="between" :gap="2" wrap>
          <span class="rin-text" data-tone="muted">{{ t("adminInsights.storagePendingEvents") }}</span>
          <span class="rin-insights-numeric rin-insights-storage-val">{{ numberFmt.format(storage?.uncompactedEvents ?? 0) }}</span>
        </RinRow>
        <RinRow align="center" justify="between" :gap="2" wrap>
          <span class="rin-text" data-tone="muted">{{ t("adminInsights.storageLastCompact") }}</span>
          <span class="rin-insights-numeric rin-insights-storage-val">
            {{
              storage?.lastCompactedAt
                ? new Date(storage.lastCompactedAt).toLocaleString(locale)
                : t("adminInsights.storageNever")
            }}
          </span>
        </RinRow>
        <span v-if="loadError" class="rin-text rin-insights-error" data-size="xs">
          {{ t("adminInsights.loadFailed") }}
        </span>
        <span v-else class="rin-text" data-size="xs" data-tone="muted">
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
</template>
