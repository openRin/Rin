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
import { Check, GripVertical, Pencil } from "lucide-vue-next";

const props = defineProps<{
  friend: FriendDTO;
  canDrag: boolean;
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
  approve: [];
  edit: [];
  dragStart: [event: DragEvent];
  dragOver: [event: DragEvent];
  dragLeave: [event: DragEvent];
  drop: [event: DragEvent];
  dragEnd: [];
}>();

const { t } = useAdminI18n();

const STATUS_LABELS = {
  approved: "adminFriends.statusApproved",
  rejected: "adminFriends.statusRejected",
  pending: "adminFriends.statusPending",
} as const;
const HEALTH_LABELS = {
  healthy: "adminFriends.healthHealthy",
  unreachable: "adminFriends.healthUnreachable",
  unknown: "adminFriends.healthUnknown",
} as const;
const statusLabel = (status: FriendStatus) =>
  t(STATUS_LABELS[status] ?? "adminFriends.statusPending");
const healthLabel = (health: FriendDTO["healthStatus"]) =>
  t(HEALTH_LABELS[health as keyof typeof HEALTH_LABELS] ?? "adminFriends.healthUnknown");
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
    :draggable="!props.selecting && props.canDrag && !props.reordering"
    :data-selecting="props.selecting ? 'true' : 'false'"
    :data-selected="props.selected ? 'true' : 'false'"
    @click="emit('itemClick', $event)"
    @dragstart="emit('dragStart', $event)"
    @dragover="emit('dragOver', $event)"
    @dragleave="emit('dragLeave', $event)"
    @drop="emit('drop', $event)"
    @dragend="emit('dragEnd')"
  >
    <RinRow :gap="3" align="start">
      <RinRow :gap="2" align="center" class="rin-friend-leading">
        <RinCheckbox
          v-if="props.selecting"
          class="admin-select-checkbox"
          :model-value="props.selected"
          :disabled="props.busy"
          :aria-label="t('adminBatch.selectItem', { label: props.friend.name })"
          @select="(checked, ev) => emit('select', checked, ev)"
        />
        <span
          v-else-if="props.canDrag"
          class="rin-friend-drag-handle"
          :title="t('adminFriends.dragToReorder')"
          :aria-label="t('adminFriends.dragToReorder')"
        >
          <GripVertical :size="15" />
        </span>
        <span class="rin-avatar" data-size="lg">
          <RinImage
            :src="props.friend.avatarUrl"
            :alt="props.friend.name"
            size="xs"
            draggable="false"
          />
        </span>
      </RinRow>

      <RinColumn :gap="1" class="rin-friend-body">
        <RinRow :gap="2" align="center" justify="between" class="rin-friend-header">
          <a
            :href="props.friend.siteUrl"
            target="_blank"
            rel="noopener noreferrer"
            draggable="false"
            class="rin-text rin-friend-name"
            data-size="sm"
            data-weight="semibold"
            data-truncate="true"
            :title="props.friend.name"
          >
            {{ props.friend.name }}
          </a>
          <RinRow :gap="1" align="center" class="rin-friend-actions">
            <RinButton
              v-if="props.friend.status !== 'approved'"
              size="sm"
              variant="ghost"
              :title="t('adminFriends.approve')"
              :aria-label="t('adminFriends.approve')"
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

        <span
          class="rin-text"
          data-size="xs"
          data-tone="muted"
          data-truncate="true"
          :title="props.friend.description || props.friend.siteUrl"
        >{{ props.friend.description || props.friend.siteUrl }}</span>

        <RinRow :gap="2" align="center" wrap class="rin-friend-badges">
          <RinBadge
            variant="dot"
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
          <RinBadge
            v-if="props.friend.healthStatus && props.friend.healthStatus !== 'healthy'"
            variant="dot"
            :tone="props.friend.healthStatus === 'unknown' ? 'muted' : 'warning'"
          >
            {{ healthLabel(props.friend.healthStatus) }}
          </RinBadge>
        </RinRow>
      </RinColumn>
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

.rin-friend-leading {
  flex-shrink: 0;
}

.rin-friend-body {
  flex: 1 1 0%;
  min-width: 0;
  overflow: hidden;
}

.rin-friend-header {
  min-width: 0;
  flex-wrap: wrap;
  row-gap: 0.25rem;
}

.rin-friend-name {
  flex: 1 1 8rem;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rin-friend-actions {
  flex-shrink: 0;
}

.rin-friend-badges {
  gap: 0.375rem;
  margin-top: 0.25rem;
}

.rin-friend-drag-handle {
  display: inline-flex;
  align-items: center;
  padding: 0.25rem 0.125rem;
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
