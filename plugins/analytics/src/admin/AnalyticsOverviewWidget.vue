<script setup lang="ts">
import { cachedGet, peekCache, sessionState, useAdminI18n } from "@openrin/admin-runtime";
import type { AnalyticsOverviewDTO } from "@openrin/blog-core/contracts";
import { RinButton, RinCard, RinColumn, RinGrid, RinRow } from "@openrin/ui";
import { ExternalLink, Pencil } from "lucide-vue-next";
import { onMounted, ref } from "vue";
import { RouterLink } from "vue-router";

type TopEntryItem = AnalyticsOverviewDTO["topEntries"][number];

const { t } = useAdminI18n();
const overview = ref<AnalyticsOverviewDTO | null>(
  peekCache<AnalyticsOverviewDTO>("/api/v1/admin/analytics/overview") ?? null,
);

function isPublished(item: TopEntryItem): boolean {
  return item.status !== "draft" && item.status !== "archived";
}

function getPublicEntryPath(item: TopEntryItem): string {
  return item.type === "page" ? `/${item.slug}` : `/post/${item.slug}`;
}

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
            <a
              v-if="isPublished(item)"
              :href="getPublicEntryPath(item)"
              target="_blank"
              rel="noopener noreferrer"
              class="admin-top-entry-link"
              :title="t('common.openInNewTab')"
            >
              <span class="rin-text" data-weight="medium" data-truncate="true">{{ item.title }}</span>
              <ExternalLink :size="12" class="admin-top-entry-ext" />
            </a>
            <RouterLink
              v-else
              :to="`/entries/${item.entryId}`"
              class="admin-top-entry-link"
            >
              <span class="rin-text" data-weight="medium" data-truncate="true">{{ item.title }}</span>
            </RouterLink>

            <RinRow :gap="2" align="center" style="flex-shrink: 0;">
              <span class="rin-text admin-top-entry-stats" data-tone="muted">{{ item.pv }} PV · {{ item.uv }} UV</span>
              <RouterLink :to="`/entries/${item.entryId}`">
                <RinButton
                  variant="ghost"
                  size="sm"
                  :title="t('common.edit')"
                  :aria-label="t('common.edit')"
                >
                  <Pencil :size="14" />
                </RinButton>
              </RouterLink>
            </RinRow>
          </div>
        </div>
      </RinColumn>
    </RinCard>
  </RinColumn>
</template>

<style scoped lang="less">
.admin-top-entry-link {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  min-width: 0;
  max-width: 100%;
  color: var(--rin-text);
  text-decoration: none;
  transition: color var(--rin-motion-fast);

  &:hover {
    color: var(--rin-accent);
    text-decoration: underline;
    text-underline-offset: 2px;

    .admin-top-entry-ext {
      opacity: 1;
      color: var(--rin-accent);
    }
  }
}

.admin-top-entry-ext {
  flex-shrink: 0;
  color: var(--rin-text-muted);
  opacity: 0.55;
  transition:
    opacity var(--rin-motion-fast),
    color var(--rin-motion-fast);
}

.admin-top-entry-stats {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
</style>
