<script setup lang="ts">
import { formatIsoDateTime, useAdminI18n } from "@openrin/admin-runtime";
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

defineProps<{
  comment: AdminCommentDTO;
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
  openEntryComments: [entryId: number];
  approve: [];
}>();

const { t } = useAdminI18n();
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
            <button
              v-if="selectedEntryId === null"
              type="button"
              class="admin-comment-entry-link"
              :title="t('adminComments.viewEntryComments')"
              @click.stop="emit('openEntryComments', comment.entryId)"
            >
              <FileText :size="12" />
              <span>{{ t("adminComments.onEntry", { title: comment.entryTitle }) }}</span>
            </button>
          </RinRow>
          <p class="rin-text" data-size="sm" style="white-space: pre-wrap; word-break: break-word;">
            {{ comment.content }}
          </p>
          <span class="rin-text" data-size="xs" data-tone="muted">
            {{ formatIsoDateTime(comment.createdAt) }}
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
  cursor: pointer;
  transition: color 0.15s ease;

  &:hover {
    color: var(--rin-accent);
    text-decoration: underline;
    text-underline-offset: 2px;
  }
}
</style>
