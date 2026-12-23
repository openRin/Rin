<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import type { AdminEntryListItemDTO } from "@openrin/blog-core/contracts";
import { LOCALE_LABELS } from "@openrin/contracts";
import {
  RinBadge,
  RinCheckbox,
  RinColumn,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinRow,
} from "@openrin/ui";
import { Code2, Lock, Pencil } from "lucide-vue-next";
import {
  getStatusBadgeTone,
  getStatusLabelKey,
  getVisibilityBadgeTone,
  getVisibilityLabelKey,
} from "../server/entry-meta.ts";

defineProps<{
  item: AdminEntryListItemDTO;
  selecting: boolean;
  selected: boolean;
  busy: boolean;
  menuItems: RinDropdownMenuItem[];
}>();

const emit = defineEmits<{
  rowClick: [event: MouseEvent];
  toggleSelect: [checked: boolean, event: MouseEvent];
}>();

const { t } = useAdminI18n();
</script>

<template>
  <div
    class="admin-list-row admin-selectable-row"
    :data-selecting="selecting ? 'true' : 'false'"
    :data-selected="selected ? 'true' : 'false'"
    style="padding: 1rem 1.25rem; flex-wrap: wrap;"
    @click="emit('rowClick', $event)"
  >
    <RinRow :gap="3" align="start" style="min-width: 0; flex: 1 1 14rem;">
      <RinCheckbox
        v-if="selecting"
        class="admin-select-checkbox"
        :model-value="selected"
        :disabled="busy"
        :aria-label="t('adminBatch.selectItem', { label: item.translations[0]?.title || item.slug })"
        @select="(checked, ev) => emit('toggleSelect', checked, ev as MouseEvent)"
      />
      <RinColumn :gap="1" style="min-width: 0; flex: 1 1 0%;">
        <RinRow :gap="2" align="center" wrap>
          <RouterLink :to="`/entries/${item.id}`" class="rin-text" data-size="sm" data-weight="semibold">
            {{ item.translations[0]?.title || item.slug }}
          </RouterLink>
          <RinBadge v-if="item.type === 'page'" tone="default" :dot="false">
            {{ t("adminEditor.typePage") }}
          </RinBadge>
          <RinBadge variant="dot" :tone="getStatusBadgeTone(item.status)">
            {{ t(getStatusLabelKey(item.status)) }}
          </RinBadge>
          <RinBadge
            v-if="item.status === 'published' && !item.listed"
            :tone="getVisibilityBadgeTone(item.status, item.listed)"
            :dot="false"
          >
            {{ t(getVisibilityLabelKey(item.status, item.listed)) }}
          </RinBadge>
          <RinBadge v-if="item.pinned" tone="accent">{{ t("adminEntries.pinned") }}</RinBadge>
          <RinBadge v-if="item.hasPassword" tone="warning" :dot="false">
            <Lock :size="11" />
            <span>{{ t("adminEntries.protected") }}</span>
          </RinBadge>
          <RinBadge v-if="item.allowRawHtml" tone="warning" :dot="false">
            <Code2 :size="11" />
            <span>{{ t("adminEditor.rawHtmlBadge") }}</span>
          </RinBadge>
        </RinRow>
        <RinRow :gap="2" align="center" wrap class="rin-text" data-size="xs" data-tone="muted">
          <code>/{{ item.type === "post" ? "post/" : "" }}{{ item.slug }}</code>
          <span>·</span>
          <span>{{ item.authorName }}</span>
          <template v-if="item.translations.length > 0">
            <span>·</span>
            <span>{{ item.translations.map((tr) => LOCALE_LABELS[tr.locale]).join(" · ") }}</span>
          </template>
        </RinRow>
      </RinColumn>
    </RinRow>

    <RinRow :gap="1" align="center">
      <RouterLink
        :to="`/entries/${item.id}`"
        class="rin-button"
        data-variant="ghost"
        data-size="sm"
        :title="t('common.edit')"
        :aria-label="t('common.edit')"
      >
        <Pencil :size="15" />
      </RouterLink>
      <RinDropdownMenu :items="menuItems" :aria-label="t('common.moreActions')" />
    </RinRow>
  </div>
</template>
