<script setup lang="ts">
import { cachedGet, peekCache, sessionState, useAdminI18n } from "@openrin/admin-sdk";
import type { AnalyticsOverviewDTO } from "@openrin/contracts";
import { RinCard, RinColumn, RinGrid } from "@openrin/ui";
import { onMounted, ref } from "vue";

const { t } = useAdminI18n();
const overview = ref<AnalyticsOverviewDTO | null>(
  peekCache<AnalyticsOverviewDTO>("/api/v1/admin/analytics/overview") ?? null,
);

onMounted(async () => {
  if (sessionState.user?.role !== "admin") {
    overview.value = null;
    return;
  }
  overview.value = await cachedGet<AnalyticsOverviewDTO>("/api/v1/admin/analytics/overview").catch(
    () => null,
  );
});
</script>

<template>
  <RinColumn v-if="overview" :gap="6">
    <RinGrid :cols="4" :gap="4">
      <RinCard variant="elevated" padding="md">
        <RinColumn :gap="2" justify="center" class="admin-stat-card-body">
          <span class="rin-text" data-size="xs" data-tone="muted">{{ t("adminDashboard.totalPv") }}</span>
          <div class="admin-stat-value">{{ overview.totalPv }}</div>
        </RinColumn>
      </RinCard>
      <RinCard variant="elevated" padding="md">
        <RinColumn :gap="2" justify="center" class="admin-stat-card-body">
          <span class="rin-text" data-size="xs" data-tone="muted">{{ t("adminDashboard.publishedEntries") }}</span>
          <div class="admin-stat-value">
            {{ overview.publishedEntries }}
            <span class="rin-text" data-size="xs" data-tone="muted" data-weight="normal">/ {{ overview.totalEntries }}</span>
          </div>
        </RinColumn>
      </RinCard>
      <RinCard variant="elevated" padding="md">
        <RinColumn :gap="2" justify="center" class="admin-stat-card-body">
          <span class="rin-text" data-size="xs" data-tone="muted">{{ t("adminDashboard.pendingComments") }}</span>
          <div class="admin-stat-value">{{ overview.pendingComments }}</div>
        </RinColumn>
      </RinCard>
      <RinCard variant="elevated" padding="md">
        <RinColumn :gap="2" justify="center" class="admin-stat-card-body">
          <span class="rin-text" data-size="xs" data-tone="muted">{{ t("adminDashboard.pendingFriends") }}</span>
          <div class="admin-stat-value">{{ overview.pendingFriends }}</div>
        </RinColumn>
      </RinCard>
    </RinGrid>

    <RinCard v-if="overview.topEntries.length > 0" variant="elevated" padding="md">
      <RinColumn :gap="3">
        <h2 class="rin-text" data-size="sm" data-weight="semibold">{{ t("adminDashboard.topEntries") }}</h2>
        <div class="admin-divider-list rin-text" data-size="xs">
          <div
            v-for="item in overview.topEntries"
            :key="item.entryId"
            class="admin-list-row"
            style="padding-block: 0.5rem;"
          >
            <span class="rin-text" data-weight="medium" data-truncate="true">{{ item.title }}</span>
            <span class="rin-text" data-tone="muted" style="flex-shrink: 0;">{{ item.pv }} PV · {{ item.uv }} UV</span>
          </div>
        </div>
      </RinColumn>
    </RinCard>
  </RinColumn>
</template>
