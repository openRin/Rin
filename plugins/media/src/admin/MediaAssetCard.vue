<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import type { MediaAssetDTO } from "@openrin/contracts";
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
import { Copy, Layers } from "lucide-vue-next";
import { useRouter } from "vue-router";
import { formatBytes, formatRefLabel, navigateToRef, refIcon } from "./media-formatters.ts";

defineProps<{
  asset: MediaAssetDTO;
  selecting: boolean;
  selected: boolean;
  busy: boolean;
  menuItems: RinDropdownMenuItem[];
}>();

const emit = defineEmits<{
  itemClick: [event: MouseEvent];
  toggleSelect: [checked: boolean, event: MouseEvent];
  openVariants: [];
  copyMarkdown: [];
}>();

const { t } = useAdminI18n();
const router = useRouter();
</script>

<template>
  <RinCard
    variant="elevated"
    padding="sm"
    class="admin-selectable-item"
    :data-selecting="selecting ? 'true' : 'false'"
    :data-selected="selected ? 'true' : 'false'"
    @click="emit('itemClick', $event)"
  >
    <RinColumn :gap="3">
      <div class="admin-media-thumb-wrap">
        <div v-if="selecting" class="admin-media-select-badge">
          <RinCheckbox
            :model-value="selected"
            :disabled="busy"
            :aria-label="t('adminBatch.selectItem', { label: asset.key })"
            @select="(checked, ev) => emit('toggleSelect', checked, ev)"
          />
        </div>
        <RinImage
          :src="asset.url"
          :variants="asset.variants"
          size="sm"
          :alt="asset.key"
          class="admin-media-thumb"
        />
      </div>
      <RinRow :gap="2" align="center" justify="between" wrap>
        <RinRow :gap="1" align="center" wrap>
          <RinBadge v-if="(asset.referenceCount ?? 0) === 0" tone="warning">
            {{ t("adminMedia.unused") }}
          </RinBadge>
          <button
            v-if="(asset.variants?.length ?? 0) > 0"
            type="button"
            class="admin-media-variants-btn"
            @click="emit('openVariants')"
          >
            <Layers :size="12" />
            <span>{{ t("adminMedia.variantsCount", { count: asset.variants?.length ?? 0 }) }}</span>
          </button>
          <span class="rin-text" data-size="xs" data-tone="muted">{{ formatBytes(asset.sizeBytes) }}</span>
        </RinRow>
        <RinRow :gap="1" align="center">
          <RinButton
            variant="ghost"
            size="sm"
            :title="t('adminMedia.copyMarkdown')"
            :aria-label="t('adminMedia.copyMarkdown')"
            @click="emit('copyMarkdown')"
          >
            <Copy :size="14" />
          </RinButton>
          <RinDropdownMenu :items="menuItems" :aria-label="t('common.moreActions')" />
        </RinRow>
      </RinRow>
      <RinRow v-if="(asset.references?.length ?? 0) > 0" :gap="1" align="center" wrap>
        <button
          v-for="(refItem, idx) in asset.references"
          :key="`${asset.id}-${refItem.kind}-${refItem.id ?? idx}`"
          type="button"
          class="admin-media-ref-tag"
          :data-kind="refItem.kind"
          :title="formatRefLabel(t, refItem)"
          @click="navigateToRef(router, refItem)"
        >
          <component :is="refIcon(refItem.kind)" :size="12" />
          <span>{{ formatRefLabel(t, refItem) }}</span>
        </button>
      </RinRow>
    </RinColumn>
  </RinCard>
</template>
