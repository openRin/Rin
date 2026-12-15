<script setup lang="ts">
import type { MediaAssetDTO } from "@rin/contracts";
import {
  RinAlert,
  RinBadge,
  RinButton,
  RinCard,
  RinColumn,
  RinEmptyState,
  RinGrid,
  RinRow,
} from "@rin/ui";
import { Copy, Trash2, UploadCloud } from "lucide-vue-next";
import { onMounted, ref } from "vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";

const { t } = useAdminI18n();
const assets = ref<MediaAssetDTO[]>([]);
const fileInput = ref<HTMLInputElement | null>(null);
const uploading = ref(false);
const errorMsg = ref("");

async function loadMedia() {
  const mediaRes = await apiClient.listMedia();
  assets.value = mediaRes.items;
}

onMounted(loadMedia);

async function handleFiles(files: FileList | null) {
  if (!files || files.length === 0) return;
  uploading.value = true;
  errorMsg.value = "";
  try {
    for (const file of Array.from(files)) {
      await apiClient.uploadMedia(file);
    }
    await loadMedia();
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : t("adminMedia.uploadFailed");
  } finally {
    uploading.value = false;
  }
}

async function copyMarkdown(asset: MediaAssetDTO) {
  await navigator.clipboard.writeText(`![](${asset.url})`);
}

async function handleDelete(id: number) {
  await apiClient.deleteMedia(id);
  await loadMedia();
}
</script>

<template>
  <RinColumn :gap="6">
    <RinCard
      variant="flat"
      padding="lg"
      class="admin-dropzone"
      @click="fileInput?.click()"
      @dragover.prevent
      @drop.prevent="handleFiles($event.dataTransfer?.files ?? null)"
    >
      <RinColumn :gap="2" align="center">
        <UploadCloud width="32" height="32" class="rin-text" data-tone="muted" />
        <span class="rin-text" data-size="sm" data-weight="medium">
          {{ uploading ? t("adminMedia.uploading") : t("adminMedia.uploadPrompt") }}
        </span>
      </RinColumn>
      <input
        ref="fileInput"
        type="file"
        multiple
        accept="image/*"
        hidden
        @change="handleFiles(($event.target as HTMLInputElement).files)"
      />
    </RinCard>

    <RinAlert v-if="errorMsg" tone="error">{{ errorMsg }}</RinAlert>

    <RinEmptyState v-if="assets.length === 0" :title="t('adminMedia.empty')" />

    <RinGrid v-else :cols="3" :gap="4">
      <RinCard v-for="asset in assets" :key="asset.id" variant="elevated" padding="sm">
        <RinColumn :gap="3">
          <img :src="asset.url" :alt="asset.key" class="admin-media-thumb" loading="lazy" />
          <RinRow :gap="2" align="center" justify="between">
            <RinRow :gap="2" align="center">
              <RinBadge tone="muted">{{ asset.storageBackend.toUpperCase() }}</RinBadge>
              <span class="rin-text" data-size="xs" data-tone="muted">{{ Math.ceil(asset.sizeBytes / 1024) }} KB</span>
            </RinRow>
            <RinRow :gap="1" align="center">
              <RinButton variant="ghost" size="sm" :title="t('adminMedia.copyMarkdown')" @click="copyMarkdown(asset)">
                <Copy width="14" height="14" />
              </RinButton>
              <RinButton variant="ghost" size="sm" :title="t('common.delete')" @click="handleDelete(asset.id)">
                <Trash2 width="14" height="14" class="rin-text" data-tone="danger" />
              </RinButton>
            </RinRow>
          </RinRow>
        </RinColumn>
      </RinCard>
    </RinGrid>
  </RinColumn>
</template>
