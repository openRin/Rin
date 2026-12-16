<script setup lang="ts">
import type { MediaAssetDTO } from "@openrin/contracts";
import {
  RinBadge,
  RinButton,
  RinColumn,
  RinDialog,
  RinEmptyState,
  RinImage,
  RinRow,
} from "@openrin/ui";
import { Copy, ExternalLink, Minimize2 } from "lucide-vue-next";
import { computed } from "vue";
import { useAdminI18n } from "../lib/i18n.ts";
import { copyWithToast } from "../lib/ui-utils.ts";

const props = defineProps<{
  open: boolean;
  asset: MediaAssetDTO | null;
  compressing?: boolean;
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  recompress: [asset: MediaAssetDTO];
}>();

const { t } = useAdminI18n();

const variants = computed(() => props.asset?.variants ?? []);

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatSavings(variantBytes: number): string {
  const orig = props.asset?.sizeBytes ?? 0;
  if (orig <= 0 || variantBytes >= orig) return "";
  const pct = Math.round(((orig - variantBytes) / orig) * 100);
  return pct > 0 ? `-${pct}%` : "";
}

async function copyUrl(url: string) {
  await copyWithToast(url, {
    success: t("common.copied"),
    error: t("common.copyFailed"),
  });
}

function openExternal(url: string) {
  window.open(url, "_blank", "noopener,noreferrer");
}
</script>

<template>
  <RinDialog
    :open="props.open"
    :title="t('adminMedia.variantsDialogTitle')"
    size="md"
    @update:open="emit('update:open', $event)"
  >
    <RinColumn v-if="props.asset" :gap="4">
      <RinRow :gap="2" align="center" justify="between" wrap>
        <RinRow :gap="2" align="center" wrap>
          <RinBadge tone="muted">{{ t("adminMedia.originalLabel") }}</RinBadge>
          <span v-if="props.asset.width && props.asset.height" class="rin-text" data-size="xs">
            {{ props.asset.width }} × {{ props.asset.height }}
          </span>
          <span class="rin-text" data-size="xs" data-tone="muted">
            {{ props.asset.mimeType }} · {{ formatBytes(props.asset.sizeBytes) }}
          </span>
        </RinRow>
        <RinRow :gap="1" align="center">
          <RinButton
            variant="secondary"
            size="sm"
            :disabled="props.compressing"
            @click="emit('recompress', props.asset)"
          >
            <Minimize2 :size="14" />
            <span>{{ t("adminMedia.recompressOne") }}</span>
          </RinButton>
          <RinButton
            variant="ghost"
            size="sm"
            :title="t('common.openInNewTab')"
            @click="openExternal(props.asset.url)"
          >
            <ExternalLink :size="14" />
          </RinButton>
        </RinRow>
      </RinRow>

      <RinEmptyState
        v-if="variants.length === 0"
        :title="t('adminMedia.noVariants')"
      />

      <RinColumn v-else :gap="2">
        <div v-for="v in variants" :key="v.id" class="admin-media-variant-row">
          <RinImage
            :src="v.url"
            size="full"
            :alt="v.preset"
            class="admin-media-variant-thumb"
          />
          <RinColumn :gap="1" style="flex: 1 1 0%; min-width: 0;">
            <RinRow :gap="2" align="center" wrap>
              <RinBadge tone="accent">{{ v.preset.toUpperCase() }}</RinBadge>
              <span class="rin-text" data-size="sm" data-weight="medium">
                {{ v.width }} × {{ v.height }}
              </span>
              <RinBadge v-if="formatSavings(v.sizeBytes)" tone="success">
                {{ formatSavings(v.sizeBytes) }}
              </RinBadge>
            </RinRow>
            <span class="rin-text" data-size="xs" data-tone="muted">
              {{ v.mimeType }} · {{ formatBytes(v.sizeBytes) }}
            </span>
          </RinColumn>
          <RinRow :gap="1" align="center">
            <RinButton
              variant="ghost"
              size="sm"
              :title="t('adminMedia.copyVariantUrl')"
              @click="copyUrl(v.url)"
            >
              <Copy :size="14" />
            </RinButton>
            <RinButton
              variant="ghost"
              size="sm"
              :title="t('common.openInNewTab')"
              @click="openExternal(v.url)"
            >
              <ExternalLink :size="14" />
            </RinButton>
          </RinRow>
        </div>
      </RinColumn>
    </RinColumn>
  </RinDialog>
</template>
