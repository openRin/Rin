<script setup lang="ts">
import { cachedGet, peekCache, sessionState, useAdminI18n } from "@openrin/admin-runtime";
import type { AnalyticsOverviewDTO } from "@openrin/blog-core/contracts";
import { RinCard, RinColumn, RinGrid, RinRow } from "@openrin/ui";
import { ExternalLink, Pencil } from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import { RouterLink } from "vue-router";

type TopEntryItem = AnalyticsOverviewDTO["topEntries"][number];

const { t } = useAdminI18n();
const overview = ref<AnalyticsOverviewDTO | null>(
  peekCache<AnalyticsOverviewDTO>("/api/v1/admin/analytics/overview") ?? null,
);

const pendingCommentsCount = computed(() => overview.value?.pendingComments ?? 0);
const pendingFriendsCount = computed(() => overview.value?.pendingFriends ?? 0);
const hasPendingModeration = computed(
  () => pendingCommentsCount.value > 0 || pendingFriendsCount.value > 0,
);
const pendingSummary = computed(() => {
  const parts: string[] = [];
  if (pendingCommentsCount.value > 0) {
    parts.push(t("adminDashboard.pendingCommentsNotice", { count: pendingCommentsCount.value }));
  }
  if (pendingFriendsCount.value > 0) {
    parts.push(t("adminDashboard.pendingFriendsNotice", { count: pendingFriendsCount.value }));
  }
  return parts.join(" · ");
});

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
    <RinCard v-if="hasPendingModeration" variant="bordered" padding="md" class="admin-pending-banner">
      <RinRow :gap="3" align="center" justify="between" wrap>
        <RinRow :gap="2" align="center" wrap class="admin-pending-banner-main">
          <span class="admin-pending-dot" aria-hidden="true" />
          <span class="rin-text" data-size="sm" data-weight="semibold">
            {{ t("adminDashboard.pendingModerationTitle") }}
          </span>
          <span class="rin-text" data-size="xs" data-tone="muted">
            {{ pendingSummary }}
          </span>
        </RinRow>
        <RinRow :gap="2" align="center" wrap>
          <RouterLink
            v-if="pendingCommentsCount > 0"
            to="/comments?status=pending"
            class="rin-button"
            data-variant="secondary"
            data-size="sm"
          >
            {{ t("adminDashboard.reviewComments") }}
          </RouterLink>
          <RouterLink
            v-if="pendingFriendsCount > 0"
            to="/friends"
            class="rin-button"
            data-variant="secondary"
            data-size="sm"
          >
            {{ t("adminDashboard.reviewFriends") }}
          </RouterLink>
        </RinRow>
      </RinRow>
    </RinCard>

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
      <RouterLink
        :to="pendingCommentsCount > 0 ? '/comments?status=pending' : '/comments'"
        class="admin-stat-card-link"
      >
        <RinCard variant="elevated" padding="md" class="admin-stat-card-interactive">
          <RinColumn :gap="2" justify="center" class="admin-stat-card-body">
            <RinRow :gap="1" align="center">
              <span v-if="pendingCommentsCount > 0" class="admin-pending-dot" aria-hidden="true" />
              <span class="rin-text" data-size="xs" data-tone="muted">{{ t("adminDashboard.pendingComments") }}</span>
            </RinRow>
            <div
              class="admin-stat-value"
              :class="{ 'admin-stat-value-warning': pendingCommentsCount > 0 }"
            >
              {{ overview.pendingComments }}
            </div>
          </RinColumn>
        </RinCard>
      </RouterLink>
      <RouterLink to="/friends" class="admin-stat-card-link">
        <RinCard variant="elevated" padding="md" class="admin-stat-card-interactive">
          <RinColumn :gap="2" justify="center" class="admin-stat-card-body">
            <RinRow :gap="1" align="center">
              <span v-if="pendingFriendsCount > 0" class="admin-pending-dot" aria-hidden="true" />
              <span class="rin-text" data-size="xs" data-tone="muted">{{ t("adminDashboard.pendingFriends") }}</span>
            </RinRow>
            <div
              class="admin-stat-value"
              :class="{ 'admin-stat-value-warning': pendingFriendsCount > 0 }"
            >
              {{ overview.pendingFriends }}
            </div>
          </RinColumn>
        </RinCard>
      </RouterLink>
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
              <RouterLink
                :to="`/entries/${item.entryId}`"
                class="rin-button"
                data-variant="ghost"
                data-size="sm"
                :title="t('common.edit')"
                :aria-label="t('common.edit')"
              >
                <Pencil :size="14" />
              </RouterLink>
            </RinRow>
          </div>
        </div>
      </RinColumn>
    </RinCard>
  </RinColumn>
</template>

<style scoped lang="less">
.admin-pending-banner {
  background: color-mix(in srgb, var(--rin-warning) 4%, var(--rin-surface));
  border-color: color-mix(in srgb, var(--rin-warning) 28%, var(--rin-border));
}

.admin-pending-banner-main {
  min-width: 0;
}

.admin-pending-dot {
  display: inline-block;
  width: 0.5rem;
  height: 0.5rem;
  border-radius: 999px;
  background: var(--rin-warning);
  flex-shrink: 0;
}

.admin-stat-card-link {
  display: block;
  color: inherit;
  text-decoration: none;
  border-radius: var(--rin-radius-lg);

  &:focus-visible {
    outline: 2px solid var(--rin-accent);
    outline-offset: 2px;
  }

  &:hover .admin-stat-card-interactive {
    border-color: var(--rin-control-border);
  }
}

.admin-stat-card-interactive {
  height: 100%;
  transition: border-color var(--rin-motion-fast);
}

.admin-stat-value-warning {
  color: var(--rin-warning);
}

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
