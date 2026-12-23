<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { AdminListState } from "@openrin/admin-ui";
import type { AdminCommentEntrySummaryDTO } from "@openrin/blog-core/contracts";
import { formatDateTimeInTz } from "@openrin/blog-core/format-time";
import { RinBadge, RinButton, RinCard, RinColumn, RinRow } from "@openrin/ui";
import { ExternalLink } from "lucide-vue-next";
import { computed } from "vue";
import { resolveBrowserTimeZone } from "./helpers.ts";

const props = defineProps<{
  loading: boolean;
  hasLoaded: boolean;
  entries: AdminCommentEntrySummaryDTO[];
  timezone?: string;
}>();

const emit = defineEmits<{
  openEntryComments: [entryId: number];
  openEntryEditor: [entryId: number];
}>();

const { t } = useAdminI18n();
const activeTimeZone = computed(() => resolveBrowserTimeZone(props.timezone));
</script>

<template>
  <RinColumn :gap="4">
    <AdminListState
      :loading="loading"
      :has-loaded="hasLoaded"
      :empty="entries.length === 0"
      :loading-text="t('common.loading')"
      :empty-title="t('adminComments.noCommentedEntries')"
    >
      <RinCard
        v-for="entry in entries"
        :key="entry.entryId"
        variant="elevated"
        padding="md"
        class="admin-comment-entry-card"
        @click="emit('openEntryComments', entry.entryId)"
      >
        <RinRow :gap="3" align="center" justify="between" wrap>
          <RinColumn :gap="1" style="min-width: 0; flex: 1 1 14rem;">
            <RinRow :gap="2" align="center" wrap>
              <span class="rin-text" data-size="sm" data-weight="semibold" data-truncate="true">
                {{ entry.entryTitle }}
              </span>
              <span class="rin-text" data-size="xs" data-tone="muted" style="font-variant-numeric: tabular-nums;">
                {{ t("adminComments.commentsCount", { count: entry.totalCount }) }}
              </span>
              <RinBadge v-if="entry.pendingCount > 0" variant="counter" tone="warning">
                {{ t("adminComments.pendingCount", { count: entry.pendingCount }) }}
              </RinBadge>
            </RinRow>
            <span class="rin-text" data-size="xs" data-tone="muted">
              {{ t("adminComments.latestCommentAt", { time: formatDateTimeInTz(entry.latestCommentAt, activeTimeZone, { seconds: true }) }) }}
            </span>
          </RinColumn>

          <RinRow :gap="2" align="center" style="flex-shrink: 0;">
            <RinButton
              variant="ghost"
              size="sm"
              :title="t('adminComments.editEntry')"
              :aria-label="t('adminComments.editEntry')"
              @click.stop="emit('openEntryEditor', entry.entryId)"
            >
              <ExternalLink :size="14" />
            </RinButton>
            <RinButton variant="secondary" size="sm" @click.stop="emit('openEntryComments', entry.entryId)">
              {{ t("adminComments.viewEntryComments") }}
            </RinButton>
          </RinRow>
        </RinRow>
      </RinCard>
    </AdminListState>
  </RinColumn>
</template>

<style scoped lang="less">
.admin-comment-entry-card {
  cursor: pointer;
  transition: border-color var(--rin-motion-fast);

  &:hover {
    border-color: var(--rin-border-strong, var(--rin-accent));
  }
}
</style>
