import {
  ApiClientError,
  toastApiError,
  type useAdminI18n,
  type useBatchSelection,
} from "@openrin/admin-runtime";
import { useAdminBatchDelete } from "@openrin/blog-admin";
import type { MediaAssetDTO } from "@openrin/contracts";
import { confirmDialog, type RinDropdownMenuItem, toast } from "@openrin/ui";
import { ExternalLink, Layers, Trash2 } from "lucide-vue-next";
import { type ComputedRef, computed, type Ref } from "vue";
import { mediaApi } from "./api.ts";
import { formatBytes } from "./media-formatters.ts";

export function useMediaActions(opts: {
  t: ReturnType<typeof useAdminI18n>["t"];
  assets: Ref<MediaAssetDTO[]>;
  unusedAssets: ComputedRef<MediaAssetDTO[]>;
  unusedBytes: ComputedRef<number>;
  cleaning: Ref<boolean>;
  compressing: Ref<boolean>;
  batch: ReturnType<typeof useBatchSelection<MediaAssetDTO>>;
  canCompressAsset: (asset: MediaAssetDTO) => boolean;
  runBatchCompress: (recompress: boolean, targetIds?: number[]) => Promise<void>;
  checkRunningCompressJob: () => Promise<void>;
  optimisticRemove: (
    id: number,
    removeFn: () => Promise<unknown>,
    options: { fallbackError: string },
  ) => Promise<boolean>;
}) {
  const {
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
  } = opts;

  const selectedBytes = computed(() =>
    batch.selectedItems.value.reduce((acc, item) => acc + item.sizeBytes, 0),
  );
  const selectedInUseCount = computed(
    () => batch.selectedItems.value.filter((item) => (item.referenceCount ?? 0) > 0).length,
  );

  const { runBatchMutation } = useAdminBatchDelete<
    MediaAssetDTO,
    {
      mode?: string;
      queuedCount?: number;
      affectedIds: number[];
      affectedCount: number;
      freedBytes: number;
    }
  >();

  async function confirmBatchDelete() {
    await runBatchMutation({
      items: assets,
      batch,
      confirm: (selected) => {
        const count = selected.length;
        const size = formatBytes(selectedBytes.value);
        const inUse = selectedInUseCount.value;
        return confirmDialog({
          title: t("adminConfirm.batchDeleteMediaTitle"),
          description:
            inUse > 0
              ? t("adminConfirm.batchDeleteMediaInUseDesc", { count, size, inUse })
              : t("adminConfirm.batchDeleteMediaDesc", { count, size }),
          confirmLabel: t("adminMedia.batchDelete"),
          cancelLabel: t("common.cancel"),
          tone: "danger",
        });
      },
      execute: (ids) => mediaApi.batchMedia({ ids, action: "delete" }),
      queuedMessage: (res, ids) =>
        t("adminMedia.batchDeleteQueued", { count: res.queuedCount ?? ids.length }),
      successMessage: (res) =>
        t("adminMedia.batchDeleted", {
          count: res.affectedCount,
          size: formatBytes(res.freedBytes),
        }),
      onError: (err) => {
        if (err instanceof ApiClientError && err.status === 409) void checkRunningCompressJob();
      },
      errorMessage: () => t("common.error"),
    });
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
      const removed = await optimisticRemove(asset.id, () => mediaApi.deleteMedia(asset.id), {
        fallbackError: t("common.error"),
      });
      if (removed) batch.removeFromSelection(asset.id);
    }
  }

  async function confirmCleanupUnused() {
    if (cleaning.value || compressing.value) return;
    if (unusedAssets.value.length === 0) {
      toast.info(t("adminMedia.cleanupNone"));
      return;
    }
    const ok = await confirmDialog({
      title: t("adminConfirm.cleanupMediaTitle"),
      description: t("adminConfirm.cleanupMediaDesc", {
        count: unusedAssets.value.length,
        size: formatBytes(unusedBytes.value),
      }),
      confirmLabel: t("common.delete"),
      cancelLabel: t("common.cancel"),
      tone: "danger",
    });
    if (!ok) return;
    cleaning.value = true;
    try {
      const res = await mediaApi.cleanupUnusedMedia();
      if (res.mode === "queue") {
        toast.info(
          t("adminMedia.cleanupQueued", { count: res.queuedCount ?? unusedAssets.value.length }),
        );
      } else if (res.deletedCount > 0) {
        const removedIds = new Set(res.deletedIds);
        assets.value = assets.value.filter((item) => !removedIds.has(item.id));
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
      if (err instanceof ApiClientError && err.status === 409) void checkRunningCompressJob();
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

  return {
    confirmBatchDelete,
    toolbarMenuItems,
    getMediaMenuItems,
  };
}
