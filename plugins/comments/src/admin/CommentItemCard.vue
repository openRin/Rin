<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { PluginSlot } from "@openrin/admin-ui";
import type { AdminCommentDTO, CommentImageDTO, CommentStatus } from "@openrin/blog-core/contracts";
import { formatDateTimeInTz } from "@openrin/blog-core/format-time";
import {
  RinBadge,
  RinButton,
  RinCard,
  RinCheckbox,
  RinColumn,
  RinDialog,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinRow,
} from "@openrin/ui";
import { Check, FileText } from "lucide-vue-next";
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";
import { resolveBrowserTimeZone } from "./helpers.ts";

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

const activeTimeZone = computed(() => resolveBrowserTimeZone(props.timezone));
const previewImage = ref<CommentImageDTO | null>(null);

function formatImageMeta(img: CommentImageDTO): string {
  const parts = [img.mimeType, `${Math.max(1, Math.round(img.sizeBytes / 1024))} KB`];
  if (img.width && img.height) parts.splice(1, 0, `${img.width}×${img.height}`);
  return parts.join(" · ");
}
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
      <RinRow :gap="3" align="start" style="flex: 1 1 14rem; min-width: 0;">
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
              v-if="comment.status !== 'approved'"
              variant="dot"
              :tone="comment.status === 'pending' ? 'warning' : 'muted'"
            >
              {{ statusLabel(comment.status) }}
            </RinBadge>
            <RouterLink
              v-if="selectedEntryId === null && comment.entryId"
              :to="{ path: '/comments', query: { entryId: String(comment.entryId) } }"
              class="admin-comment-entry-link"
              :title="t('adminComments.viewEntryComments')"
              @click.stop
            >
              <FileText :size="12" />
              <span>{{ t("adminComments.onEntry", { title: comment.entryTitle }) }}</span>
            </RouterLink>
          </RinRow>
          <p class="rin-text" data-size="sm" style="white-space: pre-wrap; word-break: break-word;">
            {{ comment.content }}
          </p>
          <RinRow v-if="comment.images?.length" :gap="2" wrap class="admin-comment-images">
            <button
              v-for="(img, idx) in comment.images"
              :key="img.id"
              type="button"
              class="admin-comment-image-btn"
              :aria-label="t('adminComments.previewImage', { index: idx + 1 })"
              @click.stop="previewImage = img"
            >
              <img
                :src="img.url"
                :alt="t('adminComments.previewImage', { index: idx + 1 })"
                loading="lazy"
                decoding="async"
                class="admin-comment-image-thumb"
              />
            </button>
          </RinRow>
          <RinRow :gap="2" align="center" wrap class="rin-text" data-size="xs" data-tone="muted">
            <span>
              {{ formatDateTimeInTz(comment.createdAt, activeTimeZone, { seconds: true }) }}
            </span>
            <template v-if="comment.meta?.length">
              <span
                v-for="(item, idx) in comment.meta"
                :key="item.key ? `${item.key}-${idx}` : idx"
                class="admin-comment-meta-item"
                :title="item.title"
              >
                {{ item.label }}
              </span>
            </template>
            <PluginSlot name="comments:item-meta" :slot-props="{ comment }" />
          </RinRow>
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

    <RinDialog
      :open="previewImage !== null"
      :title="t('adminComments.imagePreviewTitle')"
      size="lg"
      @update:open="(val) => { if (!val) previewImage = null; }"
    >
      <RinColumn v-if="previewImage" :gap="3" align="center">
        <img
          :src="previewImage.url"
          :alt="t('adminComments.imagePreviewTitle')"
          class="admin-comment-image-full"
        />
        <span class="rin-text" data-size="xs" data-tone="muted" style="font-variant-numeric: tabular-nums;">
          {{ formatImageMeta(previewImage) }}
        </span>
      </RinColumn>
    </RinDialog>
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
  transition: color var(--rin-motion-fast);

  &:hover {
    color: var(--rin-accent);
    text-decoration: underline;
    text-underline-offset: 2px;
  }
}

.admin-comment-meta-item {
  min-width: 0;
  overflow-wrap: anywhere;

  &:not(:last-child)::after {
    content: "·";
    margin-left: 0.5rem;
    opacity: 0.6;
  }
}

.admin-comment-images {
  margin-top: 0.25rem;
}

.admin-comment-image-btn {
  display: inline-flex;
  padding: 0;
  border: 1px solid var(--rin-border);
  border-radius: var(--rin-radius-md);
  background: var(--rin-surface);
  overflow: hidden;
  cursor: zoom-in;
  transition: opacity var(--rin-motion-fast);

  &:hover {
    opacity: 0.88;
  }

  &:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--rin-accent) 55%, transparent);
    outline-offset: 2px;
  }
}

.admin-comment-image-thumb {
  display: block;
  width: 5.5rem;
  height: 4rem;
  object-fit: cover;
}

.admin-comment-image-full {
  display: block;
  max-width: 100%;
  max-height: 70dvh;
  border-radius: var(--rin-radius-md);
  border: 1px solid var(--rin-border);
  object-fit: contain;
}
</style>
