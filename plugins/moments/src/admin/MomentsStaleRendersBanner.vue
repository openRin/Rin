<script setup lang="ts">
import { refreshTaskSummary, toastApiError, useAdminI18n } from "@openrin/admin-runtime";
import { RinButton, RinCallout, RinColumn, RinProgress, RinRow, toast } from "@openrin/ui";
import { RefreshCw, Sparkles } from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import { momentsApi } from "./api.ts";

const BATCH_SIZE = 10;

const emit = defineEmits<{
  rerendered: [];
}>();

const { t } = useAdminI18n();

const staleCount = ref(0);
const running = ref(false);
const done = ref(0);
const total = ref(0);

const percent = computed(() =>
  total.value > 0 ? Math.min(100, Math.round((done.value / total.value) * 100)) : 0,
);

async function refreshSummary(): Promise<void> {
  try {
    const res = await momentsApi.listStaleRenders({ summaryOnly: true });
    staleCount.value = res.outdatedCount;
  } catch (err) {
    console.debug("[moments] Failed to check stale renders:", err);
  }
}

async function startRerender(): Promise<void> {
  if (running.value) return;
  running.value = true;
  done.value = 0;
  total.value = staleCount.value;

  try {
    if (total.value === 0) {
      await refreshSummary();
      if (staleCount.value === 0) return;
      total.value = staleCount.value;
    }

    let succeeded = 0;
    let failed = 0;

    const firstRes = await momentsApi.rerenderStaleMoments(
      { batchSize: BATCH_SIZE },
      { background: true },
    );
    if (firstRes.queued) {
      staleCount.value = 0;
      toast.info(t("adminMoments.staleRendersQueued"));
      void refreshTaskSummary(true);
      return;
    }

    succeeded += firstRes.processed;
    failed += firstRes.failed;
    done.value = succeeded + failed;
    staleCount.value = firstRes.remaining;
    total.value = Math.max(total.value, done.value + firstRes.remaining);

    let remaining = firstRes.remaining;
    let processed = firstRes.processed;
    while (remaining > 0 && processed > 0) {
      const res = await momentsApi.rerenderStaleMoments({ batchSize: BATCH_SIZE });
      succeeded += res.processed;
      failed += res.failed;
      done.value = succeeded + failed;
      remaining = res.remaining;
      processed = res.processed;
      staleCount.value = remaining;
      total.value = Math.max(total.value, done.value + remaining);
    }

    if (succeeded > 0) {
      emit("rerendered");
    }
    if (failed === 0 && staleCount.value === 0) {
      toast.success(t("adminMoments.staleRendersDone", { count: succeeded }));
    } else if (failed > 0) {
      toast.error(
        t("adminMoments.staleRendersDoneWithErrors", {
          completed: succeeded,
          failed,
        }),
      );
      await refreshSummary();
    } else if (succeeded > 0) {
      toast.success(t("adminMoments.staleRendersDone", { count: succeeded }));
    }
  } catch (err) {
    toastApiError(err, t("adminMoments.staleRendersFailed"));
    await refreshSummary();
  } finally {
    running.value = false;
  }
}

onMounted(() => {
  void refreshSummary();
});
</script>

<template>
  <RinCallout v-if="staleCount > 0 || running" :tone="running ? 'info' : 'warning'" compact>
    <RinProgress
      v-if="running"
      spinning
      :indeterminate="total === 0"
      :value="percent"
      :label="
        total > 0
          ? t('adminMoments.staleRendersProgress', { done, total })
          : t('adminMoments.staleRendersPreparing')
      "
      :hint="t('adminMoments.staleRendersHint')"
    />
    <RinRow v-else :gap="3" align="center" justify="between" wrap>
      <RinRow :gap="2" align="start" class="rin-stale-moments-lead">
        <span class="rin-callout-icon rin-stale-moments-icon" aria-hidden="true">
          <Sparkles :size="15" />
        </span>
        <RinColumn :gap="1" class="rin-stale-moments-copy">
          <strong class="rin-stale-moments-title">
            {{ t("adminMoments.staleRendersTitle", { count: staleCount }) }}
          </strong>
          <p class="rin-stale-moments-desc">
            {{ t("adminMoments.staleRendersDesc") }}
          </p>
        </RinColumn>
      </RinRow>
      <RinButton type="button" variant="secondary" size="sm" @click="void startRerender()">
        <RefreshCw :size="14" />
        <span>{{ t("adminMoments.staleRendersAction") }}</span>
      </RinButton>
    </RinRow>
  </RinCallout>
</template>

<style scoped lang="less">
.rin-stale-moments-lead {
  flex: 1 1 16rem;
  min-width: 0;
}

.rin-stale-moments-icon {
  margin-top: 0.125rem;
}

.rin-stale-moments-copy {
  min-width: 0;
}

.rin-stale-moments-title {
  font-size: 0.875rem;
  font-weight: 600;
  line-height: 1.35;
  color: var(--rin-text);
}

.rin-stale-moments-desc {
  margin: 0;
  font-size: 0.8125rem;
  line-height: 1.5;
  color: var(--rin-text-muted);
}
</style>
