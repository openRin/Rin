import {
  ApiClientError,
  compressUrlToVariants,
  toastApiError,
  usePolling,
} from "@openrin/admin-runtime";
import {
  isCompressibleImageMime,
  type MediaAssetDTO,
  needsThumbnailGeneration,
} from "@openrin/contracts";
import type { TranslateFn } from "@openrin/i18n";
import { toast } from "@openrin/ui";
import { computed, type Ref, ref } from "vue";
import { mediaApi } from "./api.ts";
import { formatBytes } from "./media-formatters.ts";

let cachedImagesBound = false;

export function useMediaCompress(params: {
  t: TranslateFn;
  assets: Ref<MediaAssetDTO[]>;
  cleaning: Ref<boolean>;
  loadMedia: (force?: boolean) => Promise<void>;
}) {
  const { t, assets, cleaning, loadMedia } = params;
  const compressing = ref(false);
  const compressDone = ref(0);
  const compressTotal = ref(0);
  const imagesBound = ref(cachedImagesBound);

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

  async function compressAssetsInBrowser(targetIds: number[]) {
    let variantsCount = 0;
    let savedBytes = 0;
    let failedCount = 0;
    const assetById = new Map(assets.value.map((a) => [a.id, a]));
    let cursor = 0;
    async function worker() {
      while (cursor < targetIds.length) {
        const id = targetIds[cursor++]!;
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
              if (v.sizeBytes < asset.sizeBytes) savedBytes += asset.sizeBytes - v.sizeBytes;
            }
          }
        } catch (err) {
          if (!(err instanceof ApiClientError && err.status === 404)) failedCount += 1;
        } finally {
          compressDone.value += 1;
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(2, targetIds.length) }, () => worker()));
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
        const { variantsCount, savedBytes, failedCount } = await compressAssetsInBrowser(
          res.pendingAssetIds ?? [],
        );
        await loadMedia(true);
        compressing.value = false;
        if (variantsCount > 0) {
          toast.success(
            t("adminMedia.compressDone", { count: variantsCount, size: formatBytes(savedBytes) }),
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

  return {
    compressing,
    compressDone,
    compressTotal,
    canCompressAsset,
    pendingCompressCount,
    checkRunningCompressJob,
    runBatchCompress,
  };
}
