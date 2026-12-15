<script setup lang="ts">
import type { MediaAssetDTO, UserDTO } from "@rin/contracts";
import { RinBadge, RinButton, RinCard, RinEmptyState } from "@rin/ui";
import { Copy, Trash2, UploadCloud } from "lucide-vue-next";
import { onMounted, ref } from "vue";
import AdminShell from "../components/AdminShell.vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";

const me = ref<UserDTO | null>(null);
const assets = ref<MediaAssetDTO[]>([]);
const fileInput = ref<HTMLInputElement | null>(null);
const uploading = ref(false);
const errorMsg = ref("");

async function loadMedia() {
  const [meRes, mediaRes] = await Promise.all([apiClient.getMe(), apiClient.listMedia()]);
  me.value = meRes.user;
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
    errorMsg.value = err instanceof ApiClientError ? err.message : "Upload failed";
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
  <AdminShell v-if="me" :user="me" title="Media Library">
    <div class="space-y-6">
      <RinCard
        variant="flat"
        padding="lg"
        class="border border-dashed border-[var(--rin-border)] text-center cursor-pointer"
        @click="fileInput?.click()"
        @dragover.prevent
        @drop.prevent="handleFiles($event.dataTransfer?.files ?? null)"
      >
        <UploadCloud class="w-8 h-8 mx-auto text-[var(--rin-text-muted)]" />
        <p class="mt-2 text-sm font-medium">
          {{ uploading ? "Uploading..." : "Click or drag images here to upload" }}
        </p>
        <p class="mt-1 text-xs text-[var(--rin-text-muted)]">
          PNG, JPEG, WebP, GIF, AVIF up to 10 MB (R2 binding or S3 configured in Settings)
        </p>
        <input
          ref="fileInput"
          type="file"
          multiple
          accept="image/*"
          class="hidden"
          @change="handleFiles(($event.target as HTMLInputElement).files)"
        />
      </RinCard>

      <p v-if="errorMsg" class="rounded-[var(--rin-radius-md)] border border-[var(--rin-danger)]/30 bg-[var(--rin-danger)]/10 px-4 py-2 text-xs text-[var(--rin-danger)]">
        {{ errorMsg }}
      </p>

      <RinEmptyState v-if="assets.length === 0" title="No uploaded media assets yet" />

      <div v-else class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <RinCard v-for="asset in assets" :key="asset.id" variant="elevated" padding="sm">
          <div class="aspect-video rounded-[var(--rin-radius-md)] overflow-hidden bg-[var(--rin-surface-muted)] mb-3">
            <img :src="asset.url" :alt="asset.key" class="w-full h-full object-cover" loading="lazy" />
          </div>
          <div class="flex items-center justify-between gap-2 text-xs">
            <div class="min-w-0">
              <RinBadge tone="muted">{{ asset.storageBackend.toUpperCase() }}</RinBadge>
              <span class="ml-1.5 text-[var(--rin-text-muted)]">{{ Math.ceil(asset.sizeBytes / 1024) }} KB</span>
            </div>
            <div class="flex items-center gap-1">
              <RinButton variant="ghost" size="sm" title="Copy Markdown" @click="copyMarkdown(asset)">
                <Copy class="w-3.5 h-3.5" />
              </RinButton>
              <RinButton variant="ghost" size="sm" @click="handleDelete(asset.id)">
                <Trash2 class="w-3.5 h-3.5 text-[var(--rin-danger)]" />
              </RinButton>
            </div>
          </div>
        </RinCard>
      </div>
    </div>
  </AdminShell>
</template>
