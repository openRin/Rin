import { toastApiError } from "@openrin/admin-runtime";
import type { TranslateFn } from "@openrin/i18n";
import { toast } from "@openrin/ui";
import { encodeImageFileBlurHash } from "@openrin/ui/blurhash";
import { computed, ref } from "vue";
import { type BlurhashMissingItemDTO, mediaApi } from "./api.ts";

const FETCH_CHUNK = 50;
const UPLOAD_CHUNK = 25;
const ENCODE_CONCURRENCY = 2;

export function useMediaBlurHashBackfill(params: {
  t: TranslateFn;
  loadMedia: (force?: boolean) => Promise<void>;
}) {
  const { t, loadMedia } = params;
  const open = ref(false);
  const checking = ref(false);
  const running = ref(false);
  const schemaReady = ref(true);
  const totalMissing = ref(0);
  const doneCount = ref(0);
  const updatedCount = ref(0);
  const failedCount = ref(0);
  const finished = ref(false);
  let cancelRequested = false;

  const progressPct = computed(() =>
    totalMissing.value > 0
      ? Math.min(100, Math.round((doneCount.value / totalMissing.value) * 100))
      : 0,
  );

  async function refreshMissingCount() {
    checking.value = true;
    try {
      const res = await mediaApi.getMissingBlurhashes({ limit: 1 });
      schemaReady.value = res.schemaReady;
      totalMissing.value = res.totalMissing;
    } catch (err) {
      toastApiError(err, t("common.error"));
    } finally {
      checking.value = false;
    }
  }

  function openDialog() {
    finished.value = false;
    open.value = true;
    if (!running.value) {
      void refreshMissingCount();
    }
  }

  function requestCancel() {
    cancelRequested = true;
  }

  async function encodeAssetBlob(item: BlurhashMissingItemDTO): Promise<string | null> {
    try {
      const res = await fetch(item.url, {
        credentials: item.url.startsWith("/") ? "include" : "omit",
      });
      if (!res.ok) return null;
      const blob = await res.blob();
      const meta = await encodeImageFileBlurHash(blob);
      return meta?.hash || null;
    } catch {
      return null;
    }
  }

  async function flushBuffer(buffer: Array<{ id: number; blurhash: string }>) {
    if (buffer.length === 0) return;
    const batch = buffer.splice(0, buffer.length);
    const res = await mediaApi.submitBlurhashBatch(batch);
    updatedCount.value += res.updatedCount;
    if (res.skippedCount > 0) {
      failedCount.value += res.skippedCount;
    }
  }

  async function startBackfill() {
    if (running.value) return;
    running.value = true;
    finished.value = false;
    cancelRequested = false;
    doneCount.value = 0;
    updatedCount.value = 0;
    failedCount.value = 0;

    let afterId = 0;
    const pendingBuffer: Array<{ id: number; blurhash: string }> = [];

    try {
      while (!cancelRequested) {
        const page = await mediaApi.getMissingBlurhashes({ limit: FETCH_CHUNK, afterId });
        schemaReady.value = page.schemaReady;
        if (!page.schemaReady) break;
        if (doneCount.value === 0) {
          totalMissing.value = page.totalMissing;
        }
        if (page.items.length === 0) break;

        let cursor = 0;
        const worker = async () => {
          while (!cancelRequested && cursor < page.items.length) {
            const item = page.items[cursor++]!;
            const hash = await encodeAssetBlob(item);
            if (hash) {
              pendingBuffer.push({ id: item.id, blurhash: hash });
              if (pendingBuffer.length >= UPLOAD_CHUNK) {
                await flushBuffer(pendingBuffer);
              }
            } else {
              failedCount.value += 1;
            }
            doneCount.value += 1;
          }
        };

        await Promise.all(
          Array.from({ length: Math.min(ENCODE_CONCURRENCY, page.items.length) }, () => worker()),
        );
        await flushBuffer(pendingBuffer);

        const last = page.items[page.items.length - 1];
        if (!last || last.id <= afterId) break;
        afterId = last.id;
      }

      if (updatedCount.value > 0) {
        await loadMedia(true);
      }
      await refreshMissingCount();
      finished.value = !cancelRequested;

      if (cancelRequested) {
        toast.info(
          t("adminMedia.blurhashCancelled", {
            updated: updatedCount.value,
          }),
        );
      } else if (updatedCount.value > 0) {
        toast.success(
          t("adminMedia.blurhashDone", {
            updated: updatedCount.value,
            failed: failedCount.value,
          }),
        );
      } else if (failedCount.value > 0) {
        toast.error(t("adminMedia.blurhashFailed", { count: failedCount.value }));
      } else {
        toast.info(t("adminMedia.blurhashNone"));
      }
    } catch (err) {
      toastApiError(err, t("common.error"));
    } finally {
      running.value = false;
      cancelRequested = false;
    }
  }

  return {
    open,
    checking,
    running,
    schemaReady,
    totalMissing,
    doneCount,
    updatedCount,
    failedCount,
    finished,
    progressPct,
    openDialog,
    startBackfill,
    requestCancel,
    refreshMissingCount,
  };
}
