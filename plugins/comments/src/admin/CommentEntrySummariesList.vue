<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { AdminListState, AdminPagination } from "@openrin/admin-ui";
import type { AdminCommentEntrySummaryDTO } from "@openrin/blog-core/contracts";
import { RinBadge, RinButton, RinCard, RinColumn, RinRow } from "@openrin/ui";
import { ExternalLink } from "lucide-vue-next";
import { computed, ref, watch } from "vue";
import { formatDateTimeInTz } from "../lib/format-time.ts";

const COMMENT_ENTRIES_PAGE_SIZE = 20;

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
const activeTimeZone = computed(() => {
  if (props.timezone?.trim()) return props.timezone.trim();
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
});
const page = ref(1);
const totalPages = computed(() =>
  Math.max(1, Math.ceil(props.entries.length / COMMENT_ENTRIES_PAGE_SIZE)),
);
const pagedEntries = computed(() => {
  const start = (page.value - 1) * COMMENT_ENTRIES_PAGE_SIZE;
  return props.entries.slice(start, start + COMMENT_ENTRIES_PAGE_SIZE);
});

watch(
  () => props.entries.length,
  () => {
    if (page.value > totalPages.value) page.value = totalPages.value;
  },
);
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
        v-for="entry in pagedEntries"
        :key="entry.entryId"
        variant="elevated"
        padding="md"
        class="admin-comment-entry-card"
        @click="emit('openEntryComments', entry.entryId)"
      >
        <RinRow :gap="3" align="center" justify="between" wrap>
          <RinColumn :gap="1" style="min-width: 0; flex: 1 1 0%;">
            <RinRow :gap="2" align="center" wrap>
              <span class="rin-text" data-size="sm" data-weight="semibold" data-truncate="true">
                {{ entry.entryTitle }}
              </span>
              <RinBadge tone="muted">
                {{ t("adminComments.commentsCount", { count: entry.totalCount }) }}
              </RinBadge>
              <RinBadge v-if="entry.pendingCount > 0" tone="warning">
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

    <AdminPagination
      :page="page"
      :page-size="COMMENT_ENTRIES_PAGE_SIZE"
      :total="entries.length"
      :loading="loading"
      @change="page = $event"
    />
  </RinColumn>
</template>

<style scoped lang="less">
.admin-comment-entry-card {
  cursor: pointer;
  transition: border-color 0.15s ease;

  &:hover {
    border-color: var(--rin-border-strong, var(--rin-accent));
  }
}
</style>
