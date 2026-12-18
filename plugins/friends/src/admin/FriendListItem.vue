<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import type { FriendDTO, FriendStatus } from "@openrin/blog-core/contracts";
import {
  RinBadge,
  RinButton,
  RinCard,
  RinCheckbox,
  RinColumn,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinImage,
  RinRow,
} from "@openrin/ui";
import { ArrowDown, ArrowUp, Check, GripVertical, Pencil } from "lucide-vue-next";

const props = defineProps<{
  friend: FriendDTO;
  index: number;
  total: number;
  highlighted: boolean;
  selecting: boolean;
  selected: boolean;
  busy: boolean;
  reordering: boolean;
  dragging: boolean;
  dragOver: boolean;
  menuItems: RinDropdownMenuItem[];
}>();

const emit = defineEmits<{
  itemClick: [event: MouseEvent];
  select: [checked: boolean, event: MouseEvent];
  move: [delta: -1 | 1];
  approve: [];
  edit: [];
  dragStart: [event: DragEvent];
  dragOver: [event: DragEvent];
  dragLeave: [];
  drop: [event: DragEvent];
  dragEnd: [];
}>();

const { t } = useAdminI18n();

function statusLabel(status: FriendStatus): string {
  switch (status) {
    case "approved":
      return t("adminFriends.statusApproved");
    case "rejected":
      return t("adminFriends.statusRejected");
    default:
      return t("adminFriends.statusPending");
  }
}

function healthLabel(health: FriendDTO["healthStatus"]): string {
  switch (health) {
    case "healthy":
      return t("adminFriends.healthHealthy");
    case "unreachable":
      return t("adminFriends.healthUnreachable");
    default:
      return t("adminFriends.healthUnknown");
  }
}
</script>

<template>
  <RinCard
    :id="`friend-${props.friend.id}`"
    variant="elevated"
    padding="md"
    class="admin-selectable-item rin-friend-card"
    :class="{
      'admin-card-highlighted': props.highlighted,
      'is-dragging': props.dragging,
      'is-drag-over': props.dragOver,
    }"
    :draggable="!props.selecting && props.total > 1 && !props.reordering"
    :data-selecting="props.selecting ? 'true' : 'false'"
    :data-selected="props.selected ? 'true' : 'false'"
    @click="emit('itemClick', $event)"
    @dragstart="emit('dragStart', $event)"
    @dragover="emit('dragOver', $event)"
    @dragleave="emit('dragLeave')"
    @drop="emit('drop', $event)"
    @dragend="emit('dragEnd')"
  >
    <RinRow :gap="3" align="start">
      <RinCheckbox
        v-if="props.selecting"
        class="admin-select-checkbox"
        :model-value="props.selected"
        :disabled="props.busy"
        :aria-label="t('adminBatch.selectItem', { label: props.friend.name })"
        @select="(checked, ev) => emit('select', checked, ev)"
      />
      <span
        v-else-if="props.total > 1"
        class="rin-friend-drag-handle"
        :title="t('adminFriends.dragToReorder')"
        :aria-label="t('adminFriends.dragToReorder')"
      >
        <GripVertical :size="15" />
      </span>
      <span class="rin-avatar" data-size="lg">
        <RinImage :src="props.friend.avatarUrl" :alt="props.friend.name" size="xs" />
      </span>
      <RinColumn :gap="1" style="min-width: 0; flex: 1 1 0%;">
        <RinRow :gap="2" align="center" wrap>
          <a
            :href="props.friend.siteUrl"
            target="_blank"
            rel="noopener noreferrer"
            class="rin-text"
            data-size="sm"
            data-weight="semibold"
            data-truncate="true"
          >
            {{ props.friend.name }}
          </a>
          <RinBadge
            :tone="
              props.friend.status === 'approved'
                ? 'success'
                : props.friend.status === 'pending'
                  ? 'warning'
                  : 'muted'
            "
          >
            {{ statusLabel(props.friend.status) }}
          </RinBadge>
          <RinBadge :tone="props.friend.healthStatus === 'healthy' ? 'success' : 'muted'">
            {{ healthLabel(props.friend.healthStatus) }}
          </RinBadge>
        </RinRow>
        <span class="rin-text" data-size="xs" data-tone="muted" data-truncate="true">{{
          props.friend.description || props.friend.siteUrl
        }}</span>
      </RinColumn>
      <RinRow :gap="1" align="center" style="flex-shrink: 0;">
        <template v-if="!props.selecting && props.total > 1">
          <RinButton
            size="sm"
            variant="ghost"
            :disabled="props.index === 0 || props.reordering"
            :title="t('adminFriends.moveUp')"
            :aria-label="t('adminFriends.moveUp')"
            @click.stop="emit('move', -1)"
          >
            <ArrowUp :size="14" />
          </RinButton>
          <RinButton
            size="sm"
            variant="ghost"
            :disabled="props.index === props.total - 1 || props.reordering"
            :title="t('adminFriends.moveDown')"
            :aria-label="t('adminFriends.moveDown')"
            @click.stop="emit('move', 1)"
          >
            <ArrowDown :size="14" />
          </RinButton>
        </template>
        <RinButton
          v-if="props.friend.status !== 'approved'"
          size="sm"
          variant="ghost"
          :title="t('adminFriends.batchApprove')"
          @click.stop="emit('approve')"
        >
          <Check :size="14" class="rin-text" data-tone="success" />
        </RinButton>
        <RinButton
          size="sm"
          variant="ghost"
          :title="t('adminFriends.editButton')"
          :aria-label="t('adminFriends.editButton')"
          @click.stop="emit('edit')"
        >
          <Pencil :size="14" />
        </RinButton>
        <RinDropdownMenu :items="props.menuItems" :aria-label="t('common.moreActions')" />
      </RinRow>
    </RinRow>
  </RinCard>
</template>

<style scoped lang="less">
.rin-friend-card {
  transition: opacity var(--rin-motion-fast), border-color var(--rin-motion-fast), box-shadow var(--rin-motion-fast);
  &.is-dragging {
    opacity: 0.45;
  }
  &.is-drag-over {
    border-color: var(--rin-accent);
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--rin-accent) 22%, transparent);
  }
}

.rin-friend-drag-handle {
  display: inline-flex;
  align-items: center;
  padding: 0.25rem 0.125rem;
  margin-top: 0.375rem;
  color: var(--rin-text-muted);
  cursor: grab;
  flex-shrink: 0;
  &:hover {
    color: var(--rin-text);
  }
  &:active {
    cursor: grabbing;
  }
}
</style>
