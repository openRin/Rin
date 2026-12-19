import {
  copyWithToast,
  toastApiError,
  useAdminI18n,
  useBatchSelection,
} from "@openrin/admin-runtime";
import type { UnexpectedMediaFileDTO } from "@openrin/contracts";
import { confirmDialog, toast } from "@openrin/ui";
import { computed, onMounted, ref, watch } from "vue";
import { mediaApi } from "./api.ts";

export interface UnexpectedMediaRow extends UnexpectedMediaFileDTO {
  id: string;
}

export const UNEXPECTED_MEDIA_PAGE_SIZE = 24;

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function useUnexpectedMedia() {
  const { t } = useAdminI18n();
  const loading = ref(false);
  const hasLoaded = ref(false);
  const storageBackend = ref<"r2" | "s3" | "none">("none");
  const scannedPrefix = ref("");
  const truncated = ref(false);
  const rawItems = ref<UnexpectedMediaFileDTO[]>([]);
  const page = ref(1);

  const rows = computed<UnexpectedMediaRow[]>(() =>
    rawItems.value.map((item) => ({ ...item, id: item.key })),
  );
  const totalPages = computed(() =>
    Math.max(1, Math.ceil(rows.value.length / UNEXPECTED_MEDIA_PAGE_SIZE)),
  );
  const pagedRows = computed(() => {
    const start = (page.value - 1) * UNEXPECTED_MEDIA_PAGE_SIZE;
    return rows.value.slice(start, start + UNEXPECTED_MEDIA_PAGE_SIZE);
  });
  const totalBytes = computed(() => rawItems.value.reduce((acc, item) => acc + item.sizeBytes, 0));

  const batch = useBatchSelection(pagedRows);

  function goToPage(nextPage: number) {
    const clamped = Math.max(1, Math.min(totalPages.value, Math.floor(nextPage)));
    if (clamped === page.value) return;
    page.value = clamped;
    batch.clearSelection();
  }

  watch(
    () => rows.value.length,
    () => {
      if (page.value > totalPages.value) page.value = totalPages.value;
    },
  );

  async function scan(force = false) {
    loading.value = true;
    try {
      const res = await mediaApi.listUnexpectedMedia(force);
      rawItems.value = res.items;
      storageBackend.value = res.storageBackend;
      scannedPrefix.value = res.prefix || "/";
      truncated.value = res.truncated;
      hasLoaded.value = true;
      if (page.value > totalPages.value) page.value = totalPages.value;
      batch.pruneSelection();
    } catch (err) {
      toastApiError(err, t("common.error"));
    } finally {
      loading.value = false;
    }
  }

  onMounted(() => {
    void scan(false);
  });

  async function copyKey(key: string) {
    await copyWithToast(key, {
      success: t("common.copied"),
      error: t("common.copyFailed"),
    });
  }

  async function confirmDeleteOne(item: UnexpectedMediaFileDTO) {
    const ok = await confirmDialog({
      title: t("adminMedia.unexpectedDeleteTitle"),
      description: t("adminMedia.unexpectedDeleteDesc", { key: item.key }),
      confirmLabel: t("common.delete"),
      cancelLabel: t("common.cancel"),
      tone: "danger",
    });
    if (!ok) return;
    await executeDelete([item.key], false);
  }

  async function confirmBatchDelete() {
    const keys = batch.selectedItems.value.map((item) => item.key);
    if (keys.length === 0 || batch.effectiveBusy.value) return;
    const ok = await confirmDialog({
      title: t("adminMedia.unexpectedBatchDeleteTitle"),
      description: t("adminMedia.unexpectedBatchDeleteDesc", { count: keys.length }),
      confirmLabel: t("adminMedia.batchDelete"),
      cancelLabel: t("common.cancel"),
      tone: "danger",
    });
    if (!ok) return;
    await executeDelete(keys, true);
  }

  async function executeDelete(keys: string[], isBatch: boolean) {
    batch.busy.value = true;
    try {
      const res = await mediaApi.deleteUnexpectedMedia(keys);
      const removed = new Set(res.deletedKeys);
      rawItems.value = rawItems.value.filter((item) => !removed.has(item.key));
      if (isBatch) batch.clearSelection();
      else if (keys[0]) batch.removeFromSelection(keys[0]);

      if (res.deletedCount > 0) {
        toast.success(
          isBatch
            ? t("adminMedia.unexpectedDeletedBatch", { count: res.deletedCount })
            : t("adminMedia.unexpectedDeletedOne"),
        );
      }
      if (res.skippedIndexedKeys.length > 0) {
        toast.info(
          t("adminMedia.unexpectedSkippedIndexed", { count: res.skippedIndexedKeys.length }),
        );
      }
    } catch (err) {
      toastApiError(err, t("common.error"));
    } finally {
      batch.busy.value = false;
    }
  }

  return {
    t,
    loading,
    hasLoaded,
    storageBackend,
    scannedPrefix,
    truncated,
    rows,
    pagedRows,
    page,
    totalBytes,
    batch,
    goToPage,
    scan,
    copyKey,
    confirmDeleteOne,
    confirmBatchDelete,
  };
}
