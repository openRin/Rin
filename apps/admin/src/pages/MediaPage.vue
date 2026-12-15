<script setup lang="ts">
import type { MediaAssetDTO } from "@rin/contracts";
import {
  RinBadge,
  RinButton,
  RinCard,
  RinColumn,
  RinEmptyState,
  RinFileUpload,
  RinGrid,
  RinRow,
  toast,
} from "@rin/ui";
import { Copy, Trash2 } from "lucide-vue-next";
import { onMounted, ref } from "vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";

const { t } = useAdminI18n();
const assets = ref<MediaAssetDTO[]>([]);
const uploading = ref(false);

async function loadMedia() {
  const mediaRes = await apiClient.listMedia();
  assets.value = mediaRes.items;
}

onMounted(loadMedia);

async function handleFiles(files: File[]) {
  if (files.length === 0) return;
  uploading.value = true;
  try {
    for (const file of files) {
      await apiClient.uploadMedia(file);
    }
    await loadMedia();
  } catch (err) {
    toast.error(err instanceof ApiClientError ? err.message : t("adminMedia.uploadFailed"));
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
    <RinFileUpload
      variant="dropzone"
      accept="image/*"
      multiple
      :loading="uploading"
      :label="uploading ? t('adminMedia.uploading') : t('adminMedia.uploadPrompt')"
      @select="handleFiles"
    />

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
                <Copy :size="14" />
              </RinButton>
              <RinButton variant="ghost" size="sm" :title="t('common.delete')" @click="handleDelete(asset.id)">
                <Trash2 :size="14" class="rin-text" data-tone="danger" />
              </RinButton>
            </RinRow>
          </RinRow>
        </RinColumn>
      </RinCard>
    </RinGrid>
  </RinColumn>
</template>
