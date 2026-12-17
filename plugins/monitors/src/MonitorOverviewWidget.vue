<script setup lang="ts">
import { apiRequest, useAdminI18n } from "@openrin/admin-sdk";
import { RinBadge, RinButton, RinCard, RinColumn, RinGrid, RinRow } from "@openrin/ui";
import { Activity, ArrowRight } from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";

interface PublicMonitorSummary {
  id: number;
  name: string;
  status: string;
  last_latency_ms: number | null;
}

const router = useRouter();
const { t } = useAdminI18n();
const items = ref<PublicMonitorSummary[]>([]);
const loading = ref(true);

const counts = computed(() => {
  let operational = 0;
  let degraded = 0;
  let down = 0;
  let latencySum = 0;
  let latencyCount = 0;
  for (const m of items.value) {
    if (m.status === "operational") operational += 1;
    else if (m.status === "degraded") degraded += 1;
    else if (m.status === "down") down += 1;
    if (typeof m.last_latency_ms === "number" && m.last_latency_ms > 0) {
      latencySum += m.last_latency_ms;
      latencyCount += 1;
    }
  }
  return {
    total: items.value.length,
    operational,
    degraded,
    down,
    avgLatency: latencyCount > 0 ? Math.round(latencySum / latencyCount) : null,
  };
});

onMounted(async () => {
  try {
    const res = await apiRequest<{ items: PublicMonitorSummary[] }>("/api/v1/monitors");
    items.value = res.items ?? [];
  } catch {
    // Ignore when monitors API is unavailable
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <RinCard variant="elevated" padding="md">
    <RinColumn :gap="3">
      <RinRow align="center" justify="between" :gap="2">
        <RinRow align="center" :gap="2">
          <Activity :size="16" />
          <h2 class="rin-text" data-size="sm" data-weight="semibold">
            {{ t("adminMonitors.title") }}
          </h2>
        </RinRow>
        <RinButton
          variant="secondary"
          size="sm"
          @click="router.push('/resources/monitors/targets')"
        >
          <span>{{ t("adminMonitors.manage") }}</span>
          <ArrowRight :size="14" />
        </RinButton>
      </RinRow>

      <span v-if="loading" class="rin-text" data-size="xs" data-tone="muted">
        {{ t("adminMonitors.loading") }}
      </span>

      <span v-else-if="counts.total === 0" class="rin-text" data-size="xs" data-tone="muted">
        {{ t("adminMonitors.empty") }}
      </span>

      <RinGrid v-else :cols="4" :gap="3">
        <RinColumn :gap="1">
          <span class="rin-text" data-size="xs" data-tone="muted">
            {{ t("adminMonitors.operational") }}
          </span>
          <RinBadge tone="success">{{ counts.operational }} / {{ counts.total }}</RinBadge>
        </RinColumn>
        <RinColumn :gap="1">
          <span class="rin-text" data-size="xs" data-tone="muted">
            {{ t("adminMonitors.degraded") }}
          </span>
          <RinBadge :tone="counts.degraded > 0 ? 'warning' : 'muted'">{{ counts.degraded }}</RinBadge>
        </RinColumn>
        <RinColumn :gap="1">
          <span class="rin-text" data-size="xs" data-tone="muted">
            {{ t("adminMonitors.down") }}
          </span>
          <RinBadge :tone="counts.down > 0 ? 'danger' : 'muted'">{{ counts.down }}</RinBadge>
        </RinColumn>
        <RinColumn :gap="1">
          <span class="rin-text" data-size="xs" data-tone="muted">
            {{ t("adminMonitors.avgLatency") }}
          </span>
          <span class="rin-text" data-size="sm" data-weight="semibold">
            {{ counts.avgLatency !== null ? `${counts.avgLatency} ms` : "—" }}
          </span>
        </RinColumn>
      </RinGrid>
    </RinColumn>
  </RinCard>
</template>
