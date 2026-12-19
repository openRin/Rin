import {
  copyWithToast,
  isModuleEnabled,
  sessionState,
  toastApiError,
  useAdminI18n,
  useBatchSelection,
  useCachedList,
} from "@openrin/admin-runtime";
import type { MediaAssetDTO } from "@openrin/contracts";
import {
  appendBlurHashFragment,
  type BlurHashMeta,
  encodeImageFileBlurHash,
} from "@openrin/ui/blurhash";
import { computed, onMounted, ref, watch } from "vue";
import { mediaApi } from "./api.ts";
import { useMediaActions } from "./use-media-actions.ts";
import { useMediaBlurHashBackfill } from "./use-media-blurhash.ts";
import { useMediaCompress } from "./use-media-compress.ts";

export type MediaFilterType = "all" | "entry" | "branding" | "friend" | "unused" | "unexpected";
export const ADMIN_MEDIA_PAGE_SIZE = 24;

export function useMediaPage() {
  const { t } = useAdminI18n();
  const uploading = ref(false);
  const cleaning = ref(false);
  const activeVariantsAssetId = ref<number | null>(null);
  const variantsDialogOpen = ref(false);
  const filter = ref<MediaFilterType>("all");
  const isAdminUser = computed(() => sessionState.user?.role === "admin");
  const uploadedBlurHashes = new Map<string, BlurHashMeta>();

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

  const {
    compressing,
    compressDone,
    compressTotal,
    canCompressAsset,
    pendingCompressCount,
    checkRunningCompressJob,
    runBatchCompress,
  } = useMediaCompress({
    t,
    assets,
    cleaning,
    loadMedia: async (force) => {
      await loadMedia(force);
    },
  });

  const blurhashBackfill = useMediaBlurHashBackfill({
    t,
    loadMedia: async (force) => {
      await loadMedia(force);
    },
  });

  const entryAssets = computed(() => assets.value.filter((i) => i.categories?.includes("entry")));
  const brandingAssets = computed(() =>
    assets.value.filter((i) => i.categories?.includes("branding")),
  );
  const friendAssets = computed(() => assets.value.filter((i) => i.categories?.includes("friend")));
  const unusedAssets = computed(() => assets.value.filter((i) => (i.referenceCount ?? 0) === 0));
  const unusedBytes = computed(() => unusedAssets.value.reduce((acc, i) => acc + i.sizeBytes, 0));

  const filterOptions = computed(() => {
    const base = [
      { value: "all", label: t("adminMedia.filterAll", { count: assets.value.length }) },
      { value: "entry", label: t("adminMedia.filterEntry", { count: entryAssets.value.length }) },
      {
        value: "branding",
        label: t("adminMedia.filterBranding", { count: brandingAssets.value.length }),
      },
    ];
    if (isModuleEnabled("friends") || friendAssets.value.length > 0) {
      base.push({
        value: "friend",
        label: t("adminMedia.filterFriend", { count: friendAssets.value.length }),
      });
    }
    base.push({
      value: "unused",
      label: t("adminMedia.filterUnused", { count: unusedAssets.value.length }),
    });
    if (isAdminUser.value)
      base.push({ value: "unexpected", label: t("adminMedia.filterUnexpected") });
    return base;
  });

  const filteredAssets = computed(() => {
    switch (filter.value) {
      case "entry":
        return entryAssets.value;
      case "branding":
        return brandingAssets.value;
      case "friend":
        return friendAssets.value;
      case "unused":
        return unusedAssets.value;
      default:
        return assets.value;
    }
  });

  const visibleCount = ref(ADMIN_MEDIA_PAGE_SIZE);
  const visibleAssets = computed(() => filteredAssets.value.slice(0, visibleCount.value));
  const hasMore = computed(() => visibleCount.value < filteredAssets.value.length);

  const batch = useBatchSelection(visibleAssets, {
    isBusy: () => compressing.value || cleaning.value,
  });

  function loadMore() {
    if (!hasMore.value) return;
    visibleCount.value += ADMIN_MEDIA_PAGE_SIZE;
  }

  watch(filter, () => {
    visibleCount.value = ADMIN_MEDIA_PAGE_SIZE;
    batch.clearSelection();
  });

  const selectedCompressibleIds = computed(() =>
    batch.selectedItems.value.filter(canCompressAsset).map((item) => item.id),
  );
  const activeVariantsAsset = computed(
    () => assets.value.find((item) => item.id === activeVariantsAssetId.value) ?? null,
  );

  onMounted(() => {
    void loadMedia();
    void checkRunningCompressJob();
  });

  function openVariantsDialog(asset: MediaAssetDTO) {
    activeVariantsAssetId.value = asset.id;
    variantsDialogOpen.value = true;
  }

  async function handleFiles(files: File[]) {
    if (files.length === 0) return;
    uploading.value = true;
    try {
      for (const file of files) {
        const [{ item }, blurHashMeta] = await Promise.all([
          mediaApi.uploadMedia(file),
          encodeImageFileBlurHash(file).catch(() => null),
        ]);
        if (blurHashMeta) {
          uploadedBlurHashes.set(item.url, blurHashMeta);
        }
      }
      await loadMedia(true);
    } catch (err) {
      toastApiError(err, t("adminMedia.uploadFailed"));
    } finally {
      uploading.value = false;
    }
  }

  async function copyMarkdown(asset: MediaAssetDTO) {
    const cachedMeta = uploadedBlurHashes.get(asset.url);
    const meta =
      cachedMeta ??
      (asset.blurhash
        ? {
            hash: asset.blurhash,
            ...(asset.width ? { width: asset.width } : {}),
            ...(asset.height ? { height: asset.height } : {}),
          }
        : null);
    const targetUrl = meta ? appendBlurHashFragment(asset.url, meta) : asset.url;
    await copyWithToast(`![](${targetUrl})`, {
      success: t("common.copied"),
      error: t("common.copyFailed"),
    });
  }

  async function handleBatchCompressSelected() {
    const ids = selectedCompressibleIds.value;
    if (ids.length === 0 || batch.effectiveBusy.value) return;
    await runBatchCompress(true, ids);
    batch.clearSelection();
  }

  const actions = useMediaActions({
    t,
    assets,
    unusedAssets,
    unusedBytes,
    cleaning,
    compressing,
    batch,
    canCompressAsset,
    runBatchCompress,
    checkRunningCompressJob,
    optimisticRemove,
  });

  return {
    t,
    uploading,
    cleaning,
    compressing,
    compressDone,
    compressTotal,
    variantsDialogOpen,
    filter,
    visibleCount,
    hasMore,
    isAdminUser,
    filterOptions,
    assets,
    loading,
    hasLoaded,
    filteredAssets,
    visibleAssets,
    batch,
    selectedCompressibleIds,
    activeVariantsAsset,
    pendingCompressCount,
    loadMore,
    openVariantsDialog,
    runBatchCompress,
    handleFiles,
    copyMarkdown,
    handleBatchCompressSelected,
    blurhashBackfill,
    ...actions,
  };
}
