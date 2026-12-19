import {
  copyWithToast,
  isModuleEnabled,
  sessionState,
  toastApiError,
  useAdminI18n,
  useBatchSelection,
  useCachedList,
} from "@openrin/admin-runtime";
import { useAdminPaginatedList } from "@openrin/blog-admin";
import type { MediaAssetDTO } from "@openrin/contracts";
import {
  appendBlurHashFragment,
  type BlurHashMeta,
  encodeImageFileBlurHash,
} from "@openrin/ui/blurhash";
import { computed, onMounted, ref, watch } from "vue";
import { mediaApi } from "./api.ts";
import { useMediaActions } from "./use-media-actions.ts";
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

  let clearSelection: () => void = () => {};
  const {
    page,
    totalPages,
    pagedItems: pagedAssets,
    goToPage,
  } = useAdminPaginatedList<MediaAssetDTO>({
    pageSize: ADMIN_MEDIA_PAGE_SIZE,
    sourceItems: filteredAssets,
    onPageChange: () => clearSelection(),
  });

  const batch = useBatchSelection(pagedAssets, {
    isBusy: () => compressing.value || cleaning.value,
  });
  clearSelection = batch.clearSelection;

  watch(filter, () => {
    page.value = 1;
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
    const blurHashMeta = uploadedBlurHashes.get(asset.url);
    const targetUrl = blurHashMeta ? appendBlurHashFragment(asset.url, blurHashMeta) : asset.url;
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
    page,
    totalPages,
    isAdminUser,
    filterOptions,
    assets,
    loading,
    hasLoaded,
    filteredAssets,
    pagedAssets,
    batch,
    selectedCompressibleIds,
    activeVariantsAsset,
    pendingCompressCount,
    goToPage,
    openVariantsDialog,
    runBatchCompress,
    handleFiles,
    copyMarkdown,
    handleBatchCompressSelected,
    ...actions,
  };
}
