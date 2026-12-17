<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-sdk";
import { type AdminEntryListItemDTO, LOCALE_LABELS } from "@openrin/contracts";
import {
  RinBadge,
  RinButton,
  RinCheckbox,
  RinColumn,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinRow,
} from "@openrin/ui";
import { Pencil } from "lucide-vue-next";
import { RouterLink } from "vue-router";
import {
  getStatusBadgeTone,
  getStatusLabelKey,
  getVisibilityBadgeTone,
  getVisibilityLabelKey,
} from "./entry-meta.ts";
import {
  isTranslationStale,
  isTranslationVersionOutdated,
  RENDER_VERSION,
} from "./render-version.ts";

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
    <RinRow :gap="3" align="start" style="min-width: 0; flex: 1 1 0%;">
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
          <RinBadge :tone="getStatusBadgeTone(item.status)">
            {{ t(getStatusLabelKey(item.status)) }}
          </RinBadge>
          <RinBadge :tone="getVisibilityBadgeTone(item.status, item.listed)">
            {{ t(getVisibilityLabelKey(item.status, item.listed)) }}
          </RinBadge>
          <RinBadge v-if="item.pinned" tone="accent">{{ t("adminEntries.pinned") }}</RinBadge>
        </RinRow>
        <RinRow :gap="2" align="center" wrap class="rin-text" data-size="xs" data-tone="muted">
          <code>/{{ item.type === "post" ? "post/" : "" }}{{ item.slug }}</code>
          <span>·</span>
          <span>{{ item.authorName }}</span>
          <span>·</span>
          <RinBadge
            v-for="tr in item.translations"
            :key="tr.locale"
            :tone="isTranslationStale(tr) ? 'warning' : 'default'"
            :title="isTranslationVersionOutdated(tr.renderVersion) ? t('adminEntries.renderVersionHint', { current: tr.renderVersion, latest: RENDER_VERSION }) : undefined"
          >
            {{
              !isTranslationStale(tr)
                ? LOCALE_LABELS[tr.locale]
                : isTranslationVersionOutdated(tr.renderVersion)
                  ? `${LOCALE_LABELS[tr.locale]} · v${tr.renderVersion}`
                  : `${LOCALE_LABELS[tr.locale]} · ${t("adminEntries.renderFallback")}`
            }}
          </RinBadge>
        </RinRow>
      </RinColumn>
    </RinRow>

    <RinRow :gap="1" align="center">
      <RouterLink :to="`/entries/${item.id}`">
        <RinButton variant="ghost" size="sm" :title="t('common.edit')">
          <Pencil :size="15" />
        </RinButton>
      </RouterLink>
      <RinDropdownMenu :items="menuItems" :aria-label="t('common.moreActions')" />
    </RinRow>
  </div>
</template>
