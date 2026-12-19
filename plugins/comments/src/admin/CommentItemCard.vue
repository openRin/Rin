<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import type { AdminCommentDTO, CommentStatus } from "@openrin/blog-core/contracts";
import {
  RinBadge,
  RinButton,
  RinCard,
  RinCheckbox,
  RinColumn,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinRow,
} from "@openrin/ui";
import { Check, FileText } from "lucide-vue-next";
import { computed } from "vue";
import { formatDateTimeInTz } from "../lib/format-time.ts";

const props = defineProps<{
  comment: AdminCommentDTO;
  timezone?: string;
  selectedEntryId: number | null;
  selecting: boolean;
  selected: boolean;
  busy: boolean;
  statusLabel: (status: CommentStatus) => string;
  menuItems: RinDropdownMenuItem[];
}>();

const emit = defineEmits<{
  itemClick: [event: MouseEvent];
  toggleSelect: [checked: boolean, event: MouseEvent];
  approve: [];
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

const entryPublicHref = computed(() => {
  const slug = encodeURIComponent(props.comment.entrySlug);
  return props.comment.entryType === "page" ? `/${slug}` : `/post/${slug}`;
});
</script>

<template>
  <RinCard
    variant="elevated"
    padding="md"
    class="admin-selectable-item"
    :data-selecting="selecting ? 'true' : 'false'"
    :data-selected="selected ? 'true' : 'false'"
    @click="emit('itemClick', $event)"
  >
    <RinRow :gap="3" align="start" justify="between" wrap>
      <RinRow :gap="3" align="start" style="flex: 1 1 0%; min-width: 0;">
        <RinCheckbox
          v-if="selecting"
          class="admin-select-checkbox"
          :model-value="selected"
          :disabled="busy"
          :aria-label="t('adminComments.selectComment', { author: comment.authorName })"
          @select="(checked, ev) => emit('toggleSelect', checked, ev)"
        />
        <RinColumn :gap="1" style="flex: 1 1 0%; min-width: 0;">
          <RinRow :gap="2" align="center" wrap class="rin-text" data-size="xs">
            <span class="rin-text" data-weight="semibold">{{ comment.authorName }}</span>
            <span v-if="comment.guestEmail" class="rin-text" data-tone="muted">({{ comment.guestEmail }})</span>
            <RinBadge
              :tone="comment.status === 'approved' ? 'success' : comment.status === 'pending' ? 'warning' : 'muted'"
            >
              {{ statusLabel(comment.status) }}
            </RinBadge>
            <a
              v-if="selectedEntryId === null && comment.entrySlug"
              :href="entryPublicHref"
              target="_blank"
              rel="noopener noreferrer"
              class="admin-comment-entry-link"
              :title="t('adminComments.viewEntry')"
              @click.stop
            >
              <FileText :size="12" />
              <span>{{ t("adminComments.onEntry", { title: comment.entryTitle }) }}</span>
            </a>
          </RinRow>
          <p class="rin-text" data-size="sm" style="white-space: pre-wrap; word-break: break-word;">
            {{ comment.content }}
          </p>
          <span class="rin-text" data-size="xs" data-tone="muted">
            {{ formatDateTimeInTz(comment.createdAt, activeTimeZone, { seconds: true }) }}
          </span>
        </RinColumn>
      </RinRow>

      <RinRow :gap="1" align="center" style="flex-shrink: 0;">
        <RinButton
          v-if="comment.status !== 'approved'"
          size="sm"
          variant="secondary"
          :disabled="busy"
          @click="emit('approve')"
        >
          <Check :size="14" />
          <span>{{ t("adminComments.approve") }}</span>
        </RinButton>
        <RinDropdownMenu
          :items="menuItems"
          :disabled="busy"
          :aria-label="t('common.moreActions')"
        />
      </RinRow>
    </RinRow>
  </RinCard>
</template>

<style scoped lang="less">
.admin-comment-entry-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--rin-text-muted);
  font: inherit;
  font-size: inherit;
  text-decoration: none;
  cursor: pointer;
  transition: color 0.15s ease;

  &:hover {
    color: var(--rin-accent);
    text-decoration: underline;
    text-underline-offset: 2px;
  }
}
</style>
