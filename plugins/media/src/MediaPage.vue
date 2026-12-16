<script lang="ts">
let cachedImagesBound = false;
</script>

<script setup lang="ts">
import {
  isCompressibleImageMime,
  type MediaAssetDTO,
  type MediaReferenceDTO,
  needsThumbnailGeneration,
} from "@openrin/contracts";
import {
  confirmDialog,
  RinBadge,
  RinButton,
  RinCallout,
  RinCard,
  RinCheckbox,
  RinColumn,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinFileUpload,
  RinImage,
  RinProgress,
  RinRow,
  RinSegmented,
  toast,
} from "@openrin/ui";
import {
  Copy,
  ExternalLink,
  FileText,
  Globe,
  Layers,
  Link2,
  Sparkles,
  Trash2,
  User,
} from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import {
  AdminBatchBar,
  AdminBatchControls,
  AdminListState,
  ApiClientError,
  compressUrlToVariants,
  copyWithToast,
  isModuleEnabled,
  sessionState,
  toastApiError,
  useAdminI18n,
  useBatchSelection,
  useCachedList,
  usePolling,
} from "@openrin/admin-sdk";
import { mediaApi } from "./api.ts";
import MediaVariantsDialog from "./MediaVariantsDialog.vue";
import UnexpectedMediaSection from "./UnexpectedMediaSection.vue";

const { t } = useAdminI18n();
const router = useRouter();
const uploading = ref(false);
const cleaning = ref(false);
const compressing = ref(false);
const compressDone = ref(0);
const compressTotal = ref(0);
const imagesBound = ref(cachedImagesBound);
const activeVariantsAssetId = ref<number | null>(null);
const variantsDialogOpen = ref(false);
const filter = ref<"all" | "entry" | "branding" | "unused" | "unexpected">("all");
const isAdminUser = computed(() => sessionState.user?.role === "admin");
const filterOptions = computed(() => {
  const base = [
    { value: "all", label: t("adminMedia.filterAll", { count: assets.value.length }) },
    { value: "entry", label: t("adminMedia.filterEntry", { count: entryAssets.value.length }) },
    {
      value: "branding",
      label: t("adminMedia.filterBranding", { count: brandingAssets.value.length }),
    },
    { value: "unused", label: t("adminMedia.filterUnused", { count: unusedAssets.value.length }) },
  ];
  if (isAdminUser.value) {
    base.push({ value: "unexpected", label: t("adminMedia.filterUnexpected") });
  }
  return base;
});

const {
  items: assets,
  loading,
  hasLoaded,
  load: loadMedia,
  optimisticRemove,
} = useCachedList<MediaAssetDTO>({
  peek: () => mediaApi.peekMedia()?.items,
  fetch: async (force = false) => (await mediaApi.listMedia(force)).items,
  errorMessage: () => t("common.error"),
});

const entryAssets = computed(() =>
  assets.value.filter((item) => item.categories?.includes("entry")),
);
const brandingAssets = computed(() =>
  assets.value.filter((item) => item.categories?.includes("branding")),
);
const unusedAssets = computed(() =>
  assets.value.filter((item) => (item.referenceCount ?? 0) === 0),
);
const unusedBytes = computed(() =>
  unusedAssets.value.reduce((acc, item) => acc + item.sizeBytes, 0),
);
const filteredAssets = computed(() => {
  switch (filter.value) {
    case "entry":
      return entryAssets.value;
    case "branding":
      return brandingAssets.value;
    case "unused":
      return unusedAssets.value;
    default:
      return assets.value;
  }
});

const batch = useBatchSelection(filteredAssets, {
  isBusy: () => compressing.value || cleaning.value,
});
const selectedCompressibleIds = computed(() =>
  batch.selectedItems.value.filter((item) => canCompressAsset(item)).map((item) => item.id),
);
const selectedBytes = computed(() =>
  batch.selectedItems.value.reduce((acc, item) => acc + item.sizeBytes, 0),
);
const selectedInUseCount = computed(
  () => batch.selectedItems.value.filter((item) => (item.referenceCount ?? 0) > 0).length,
);

function refIcon(kind: MediaReferenceDTO["kind"]) {
  switch (kind) {
    case "entry":
      return FileText;
    case "moment":
      return Sparkles;
    case "friend":
    case "friends_notice":
      return Link2;
    case "user_avatar":
      return User;
    default:
      return Globe;
  }
}

function formatRefLabel(refItem: MediaReferenceDTO): string {
  switch (refItem.kind) {
    case "entry":
      return t("adminMedia.refEntry", { label: refItem.label });
    case "moment":
      return t("adminMedia.refMoment", { label: refItem.label });
    case "friend":
      return t("adminMedia.refFriend", { label: refItem.label });
    case "user_avatar":
      return t("adminMedia.refUserAvatar", { label: refItem.label });
    case "site_avatar":
      return t("adminMedia.refSiteAvatar");
    case "site_favicon":
      return t("adminMedia.refSiteFavicon");
    case "site_footer":
      return t("adminMedia.refSiteFooter");
    case "friends_notice":
      return t("adminMedia.refFriendsNotice");
    case "comment":
      return `${t("admin.comments")}: ${refItem.label}`;
    case "setting":
      return `${t("admin.settings")}: ${refItem.label}`;
  }
}

function navigateToRef(refItem: MediaReferenceDTO) {
  switch (refItem.kind) {
    case "entry":
      if (refItem.id) void router.push(`/entries/${refItem.id}`);
      break;
    case "friend":
      if (isModuleEnabled("friends")) {
        void router.push({
          path: "/friends",
          ...(refItem.id ? { query: { highlight: String(refItem.id) } } : {}),
        });
      }
      break;
    case "moment":
      if (isModuleEnabled("moments")) {
        void router.push("/moments");
      }
      break;
    case "user_avatar":
      void router.push("/users");
      break;
    case "site_avatar":
    case "site_favicon":
    case "site_footer":
      void router.push("/settings");
      break;
    case "friends_notice":
      if (isModuleEnabled("friends")) {
        void router.push("/friends");
      }
      break;
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const activeVariantsAsset = computed(
  () => assets.value.find((item) => item.id === activeVariantsAssetId.value) ?? null,
);
function canCompressAsset(asset: MediaAssetDTO): boolean {
  return (
    isCompressibleImageMime(asset.mimeType, { allowAnimated: imagesBound.value }) ||
    asset.mimeType === "application/octet-stream"
  );
}

const pendingCompressCount = computed(
  () =>
    assets.value.filter((item) =>
      needsThumbnailGeneration(item, { allowAnimated: imagesBound.value }),
    ).length,
);

const { start: startCompressPoll, stop: stopCompressPoll } = usePolling(pollCompressStatus, 2500);

onMounted(() => {
  void loadMedia();
  void checkRunningCompressJob();
});

async function checkRunningCompressJob() {
  try {
    const status = await mediaApi.getBatchMediaCompressStatus();
    cachedImagesBound = Boolean(status.imagesBound);
    imagesBound.value = cachedImagesBound;
    if (status.job?.status === "running") {
      compressing.value = true;
      compressDone.value = status.job.completed + status.job.skipped + status.job.failed;
      compressTotal.value = status.job.total;
      startCompressPoll();
    }
  } catch {
    // Optional status check
  }
}

async function pollCompressStatus() {
  try {
    const res = await mediaApi.getBatchMediaCompressStatus();
    cachedImagesBound = Boolean(res.imagesBound);
    imagesBound.value = cachedImagesBound;
    const job = res.job;
    if (!job) {
      stopCompressPoll();
      compressing.value = false;
      return;
    }
    compressDone.value = job.completed + job.skipped + job.failed;
    compressTotal.value = job.total;
    if (job.status !== "running") {
      stopCompressPoll();
      compressing.value = false;
      await loadMedia(true);
      if (job.generatedVariants > 0) {
        toast.success(
          t("adminMedia.compressDone", {
            count: job.generatedVariants,
            size: formatBytes(job.savedBytes),
          }),
        );
      } else if (job.failed > 0) {
        toast.error(t("adminMedia.compressFailed", { count: job.failed }));
      } else {
        toast.info(t("adminMedia.compressNone"));
      }
    }
  } catch {
    stopCompressPoll();
    compressing.value = false;
  }
}

function openVariantsDialog(asset: MediaAssetDTO) {
  activeVariantsAssetId.value = asset.id;
  variantsDialogOpen.value = true;
}

async function compressAssetsInBrowser(targetIds: number[]): Promise<{
  variantsCount: number;
  savedBytes: number;
  failedCount: number;
}> {
  let variantsCount = 0;
  let savedBytes = 0;
  let failedCount = 0;
  const assetById = new Map(assets.value.map((a) => [a.id, a]));
  let cursor = 0;

  async function worker() {
    while (cursor < targetIds.length) {
      const idx = cursor;
      cursor += 1;
      const id = targetIds[idx]!;
      const asset = assetById.get(id);
      if (!asset) {
        compressDone.value += 1;
        continue;
      }
      try {
        const compressed = await compressUrlToVariants(asset.url);
        if (
          compressed &&
          (compressed.variants.length > 0 ||
            (!asset.width && compressed.width > 0) ||
            Boolean(compressed.detectedMimeType))
        ) {
          const res = await mediaApi.uploadMediaVariants(asset.id, compressed);
          variantsCount += res.variants.length;
          for (const v of res.variants) {
            if (v.sizeBytes < asset.sizeBytes) {
              savedBytes += asset.sizeBytes - v.sizeBytes;
            }
          }
        }
      } catch (err) {
        if (!(err instanceof ApiClientError && err.status === 404)) {
          failedCount += 1;
        }
      } finally {
        compressDone.value += 1;
      }
    }
  }

  const poolSize = Math.min(2, targetIds.length);
  await Promise.all(Array.from({ length: poolSize }, () => worker()));
  return { variantsCount, savedBytes, failedCount };
}

async function runBatchCompress(overwrite = false, scopedIds?: number[]) {
  if (compressing.value || cleaning.value) return;
  compressing.value = true;
  compressDone.value = 0;
  compressTotal.value = 0;
  try {
    const res = await mediaApi.startBatchMediaCompress({
      overwrite,
      ...(scopedIds?.length ? { assetIds: scopedIds } : {}),
    });
    if (res.totalAssets === 0) {
      compressing.value = false;
      toast.info(t("adminMedia.compressNone"));
      return;
    }

    compressTotal.value = res.totalAssets;
    if (res.mode === "browser") {
      const targetIds = res.pendingAssetIds ?? [];
      const { variantsCount, savedBytes, failedCount } = await compressAssetsInBrowser(targetIds);
      await loadMedia(true);
      compressing.value = false;
      if (variantsCount > 0) {
        toast.success(
          t("adminMedia.compressDone", {
            count: variantsCount,
            size: formatBytes(savedBytes),
          }),
        );
      } else if (failedCount > 0) {
        toast.error(t("adminMedia.compressFailed", { count: failedCount }));
      } else {
        toast.info(t("adminMedia.compressNone"));
      }
      return;
    }

    startCompressPoll();
    void pollCompressStatus();
  } catch (err) {
    compressing.value = false;
    toastApiError(err, t("common.error"));
  }
}

async function handleFiles(files: File[]) {
  if (files.length === 0) return;
  uploading.value = true;
  try {
    for (const file of files) {
      await mediaApi.uploadMedia(file);
    }
    await loadMedia(true);
  } catch (err) {
    toastApiError(err, t("adminMedia.uploadFailed"));
  } finally {
    uploading.value = false;
  }
}

async function copyMarkdown(asset: MediaAssetDTO) {
  await copyWithToast(`![](${asset.url})`, {
    success: t("common.copied"),
    error: t("common.copyFailed"),
  });
}

async function handleDelete(id: number) {
  const ok = await optimisticRemove(id, () => mediaApi.deleteMedia(id), {
    fallbackError: t("common.error"),
  });
  if (ok) batch.removeFromSelection(id);
}

async function confirmBatchDelete() {
  const selected = batch.selectedItems.value;
  if (selected.length === 0 || batch.effectiveBusy.value) return;
  const count = selected.length;
  const size = formatBytes(selectedBytes.value);
  const inUse = selectedInUseCount.value;
  const ok = await confirmDialog({
    title: t("adminConfirm.batchDeleteMediaTitle"),
    description:
      inUse > 0
        ? t("adminConfirm.batchDeleteMediaInUseDesc", { count, size, inUse })
        : t("adminConfirm.batchDeleteMediaDesc", { count, size }),
    confirmLabel: t("adminMedia.batchDelete"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (!ok) return;

  batch.busy.value = true;
  try {
    const ids = selected.map((item) => item.id);
    const res = await mediaApi.batchMedia({ ids, action: "delete" });
    const removed = new Set(res.affectedIds.length > 0 ? res.affectedIds : ids);
    assets.value = assets.value.filter((item) => !removed.has(item.id));
    batch.clearSelection();
    toast.success(
      t("adminMedia.batchDeleted", {
        count: res.affectedCount,
        size: formatBytes(res.freedBytes),
      }),
    );
  } catch (err) {
    if (err instanceof ApiClientError && err.status === 409) {
      void checkRunningCompressJob();
    }
    toastApiError(err, t("common.error"));
  } finally {
    batch.busy.value = false;
  }
}

async function handleBatchCompressSelected() {
  const ids = selectedCompressibleIds.value;
  if (ids.length === 0 || batch.effectiveBusy.value) return;
  await runBatchCompress(true, ids);
  batch.clearSelection();
}

async function confirmDelete(asset: MediaAssetDTO) {
  const refCount = asset.referenceCount ?? 0;
  const ok = await confirmDialog({
    title: t("adminConfirm.deleteMediaTitle"),
    description:
      refCount > 0
        ? t("adminConfirm.deleteMediaInUseDesc", { key: asset.key, count: refCount })
        : t("adminConfirm.deleteMediaDesc", { key: asset.key }),
    confirmLabel: t("common.delete"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (ok) {
    await handleDelete(asset.id);
  }
}

async function confirmCleanupUnused() {
  if (cleaning.value || compressing.value) return;
  const count = unusedAssets.value.length;
  if (count === 0) {
    toast.info(t("adminMedia.cleanupNone"));
    return;
  }
  const sizeLabel = formatBytes(unusedBytes.value);
  const ok = await confirmDialog({
    title: t("adminConfirm.cleanupMediaTitle"),
    description: t("adminConfirm.cleanupMediaDesc", { count, size: sizeLabel }),
    confirmLabel: t("common.delete"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (!ok) return;

  cleaning.value = true;
  try {
    const res = await mediaApi.cleanupUnusedMedia();
    const removedIds = new Set(res.deletedIds);
    assets.value = assets.value.filter((item) => !removedIds.has(item.id));
    if (res.deletedCount > 0) {
      toast.success(
        t("adminMedia.cleanupDone", {
          count: res.deletedCount,
          size: formatBytes(res.freedBytes),
        }),
      );
    } else {
      toast.info(t("adminMedia.cleanupNone"));
    }
  } catch (err) {
    if (err instanceof ApiClientError && err.status === 409) {
      void checkRunningCompressJob();
    }
    toastApiError(err, t("common.error"));
  } finally {
    cleaning.value = false;
  }
}

const toolbarMenuItems = computed<RinDropdownMenuItem[]>(() => [
  {
    id: "recompress-all",
    label: t("adminMedia.recompressAll"),
    icon: Layers,
    disabled: compressing.value || cleaning.value || assets.value.length === 0,
    onSelect: () => {
      void runBatchCompress(true);
    },
  },
  {
    id: "cleanup-unused",
    label: t("adminMedia.cleanupUnused", { count: unusedAssets.value.length }),
    icon: Trash2,
    tone: "danger",
    disabled: cleaning.value || compressing.value || unusedAssets.value.length === 0,
    onSelect: () => {
      void confirmCleanupUnused();
    },
  },
]);

function getMediaMenuItems(asset: MediaAssetDTO): RinDropdownMenuItem[] {
  const items: RinDropdownMenuItem[] = [];
  if (canCompressAsset(asset)) {
    items.push({
      id: "compress",
      label: t("adminMedia.recompressOne"),
      icon: Layers,
      disabled: compressing.value || cleaning.value,
      onSelect: () => {
        void runBatchCompress(true, [asset.id]);
      },
    });
  }
  items.push(
    {
      id: "open",
      label: t("common.openInNewTab"),
      icon: ExternalLink,
      onSelect: () => {
        window.open(asset.url, "_blank", "noopener,noreferrer");
      },
    },
    {
      id: "delete",
      label: t("common.delete"),
      icon: Trash2,
      tone: "danger",
      disabled: cleaning.value || compressing.value,
      onSelect: () => {
        void confirmDelete(asset);
      },
    },
  );
  return items;
}
</script>

<template>
  <RinColumn :gap="6" :class="{ 'admin-has-batch-bar': batch.hasSelection.value }">
    <RinFileUpload
      variant="dropzone"
      accept="image/*"
      multiple
      :loading="uploading"
      :label="uploading ? t('adminMedia.uploading') : t('adminMedia.uploadPrompt')"
      @select="handleFiles"
    />

    <RinRow v-if="assets.length > 0 || isAdminUser" :gap="2" align="center" justify="between" wrap>
      <RinSegmented
        :model-value="filter"
        :options="filterOptions"
        @update:model-value="
          filter = $event as 'all' | 'entry' | 'branding' | 'unused' | 'unexpected'
        "
      />

      <RinRow v-if="filter !== 'unexpected'" :gap="2" align="center" wrap>
        <AdminBatchControls
          :selecting="batch.selecting.value"
          :total="filteredAssets.length"
          :selected-count="batch.selectedCount.value"
          :all-selected="batch.allSelected.value"
          :some-selected="batch.someSelected.value"
          :disabled="batch.effectiveBusy.value"
          @enter="batch.enterSelection"
          @exit="batch.exitSelection"
          @toggle-all="batch.toggleAll"
        />
        <RinButton
          variant="secondary"
          size="sm"
          :disabled="compressing || cleaning || pendingCompressCount === 0"
          @click="runBatchCompress(false)"
        >
          <Layers :size="14" />
          <span>
            {{
              compressing
                ? t("adminMedia.compressingProgress", {
                    done: compressDone,
                    total: compressTotal,
                  })
                : t("adminMedia.compressAll", { count: pendingCompressCount })
            }}
          </span>
        </RinButton>
        <RinDropdownMenu :items="toolbarMenuItems" :aria-label="t('common.moreActions')" />
      </RinRow>
    </RinRow>

    <RinCallout v-if="compressing" tone="info" compact>
      <RinProgress
        spinning
        :indeterminate="compressTotal === 0"
        :value="compressTotal > 0 ? Math.round((compressDone / compressTotal) * 100) : 0"
        :label="
          t('adminMedia.compressingProgress', {
            done: compressDone,
            total: compressTotal,
          })
        "
      />
    </RinCallout>

    <UnexpectedMediaSection v-if="filter === 'unexpected'" />

    <AdminListState
      v-else
      :loading="loading"
      :has-loaded="hasLoaded"
      :empty="filteredAssets.length === 0"
      :empty-title="
        filter === 'unused' && assets.length > 0
          ? t('adminMedia.emptyUnused')
          : assets.length > 0
            ? t('adminMedia.emptyFiltered')
            : t('adminMedia.empty')
      "
      layout="grid"
      :cols="3"
      :gap="4"
    >
      <RinCard
        v-for="asset in filteredAssets"
        :key="asset.id"
        variant="elevated"
        padding="sm"
        class="admin-selectable-item"
        :data-selecting="batch.selecting.value ? 'true' : 'false'"
        :data-selected="batch.isSelected(asset.id) ? 'true' : 'false'"
        @click="batch.handleItemClick(asset.id, $event)"
      >
        <RinColumn :gap="3">
          <div class="admin-media-thumb-wrap">
            <div v-if="batch.selecting.value" class="admin-media-select-badge">
              <RinCheckbox
                :model-value="batch.isSelected(asset.id)"
                :disabled="batch.effectiveBusy.value"
                :aria-label="t('adminBatch.selectItem', { label: asset.key })"
                @select="(checked, ev) => batch.toggleItem(asset.id, checked, ev)"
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
              <RinBadge tone="muted">{{ asset.storageBackend.toUpperCase() }}</RinBadge>
              <RinBadge v-if="(asset.referenceCount ?? 0) === 0" tone="warning">
                {{ t("adminMedia.unused") }}
              </RinBadge>
              <button
                v-if="(asset.variants?.length ?? 0) > 0"
                type="button"
                class="admin-media-variants-btn"
                @click="openVariantsDialog(asset)"
              >
                <Layers :size="12" />
                <span>{{ t("adminMedia.variantsCount", { count: asset.variants?.length ?? 0 }) }}</span>
              </button>
              <span class="rin-text" data-size="xs" data-tone="muted">{{ formatBytes(asset.sizeBytes) }}</span>
            </RinRow>
            <RinRow :gap="1" align="center">
              <RinButton variant="ghost" size="sm" :title="t('adminMedia.copyMarkdown')" @click="copyMarkdown(asset)">
                <Copy :size="14" />
              </RinButton>
              <RinDropdownMenu :items="getMediaMenuItems(asset)" :aria-label="t('common.moreActions')" />
            </RinRow>
          </RinRow>
          <RinRow v-if="(asset.references?.length ?? 0) > 0" :gap="1" align="center" wrap>
            <button
              v-for="(refItem, idx) in asset.references"
              :key="`${asset.id}-${refItem.kind}-${refItem.id ?? idx}`"
              type="button"
              class="admin-media-ref-tag"
              :data-kind="refItem.kind"
              :title="formatRefLabel(refItem)"
              @click="navigateToRef(refItem)"
            >
              <component :is="refIcon(refItem.kind)" :size="12" />
              <span>{{ formatRefLabel(refItem) }}</span>
            </button>
          </RinRow>
        </RinColumn>
      </RinCard>
    </AdminListState>

    <MediaVariantsDialog
      v-model:open="variantsDialogOpen"
      :asset="activeVariantsAsset"
      :compressing="compressing || cleaning"
      @recompress="runBatchCompress(true, [$event.id])"
    />

    <AdminBatchBar
      :open="batch.hasSelection.value"
      :selected-count="batch.selectedCount.value"
      :busy="batch.effectiveBusy.value"
      @clear="batch.clearSelection"
    >
      <template #actions>
        <RinButton
          v-if="selectedCompressibleIds.length > 0"
          type="button"
          variant="secondary"
          size="sm"
          :disabled="batch.effectiveBusy.value"
          @click="void handleBatchCompressSelected()"
        >
          <Layers :size="14" />
          <span>{{ t("adminMedia.batchCompress") }}</span>
        </RinButton>
        <RinButton
          type="button"
          variant="danger"
          size="sm"
          :disabled="batch.effectiveBusy.value"
          @click="void confirmBatchDelete()"
        >
          <Trash2 :size="14" />
          <span>{{ t("adminMedia.batchDelete") }}</span>
        </RinButton>
      </template>
    </AdminBatchBar>
  </RinColumn>
</template>
