import { coreApi, toastApiError, useAdminI18n, useBatchSelection } from "@openrin/admin-sdk";
import type { AdminEntryListItemDTO, EntryBatchAction, SupportedLocale } from "@openrin/contracts";
import { confirmDialog, type RinDropdownMenuItem, toast } from "@openrin/ui";
import { ExternalLink, Languages, Pencil, Trash2 } from "lucide-vue-next";
import { computed, type Ref, ref } from "vue";
import { useRouter } from "vue-router";
import { entriesApi } from "./api.ts";
import { isTranslationStale, renderVersionState, runBatchRerender } from "./render-version.ts";
import { useBatchTranslate } from "./use-batch-translate.ts";

export function useEntriesBatchActions(params: {
  items: Ref<AdminEntryListItemDTO[]>;
  loadEntries: () => Promise<void>;
  optimisticRemove: (
    id: number,
    removeFn: () => Promise<unknown>,
    opts?: { fallbackError?: string },
  ) => Promise<boolean>;
}) {
  const router = useRouter();
  const { t } = useAdminI18n();
  const { items, loadEntries, optimisticRemove } = params;

  const translateDialogOpen = ref(false);
  const scopedTranslateEntries = ref<AdminEntryListItemDTO[]>([]);
  const enabledLocales = ref<SupportedLocale[]>(["zh-CN", "en"]);
  const defaultLocale = ref<SupportedLocale>("zh-CN");

  const {
    queueBound,
    translateJob,
    isTranslating,
    cancelling: cancellingTranslate,
    translateDoneCount,
    translatePercent,
    applyStatus: applyTranslateStatus,
    handleBatchTranslateStarted,
    cancelTranslation,
  } = useBatchTranslate({ onComplete: loadEntries });

  const batch = useBatchSelection(items, {
    isBusy: () => renderVersionState.rerendering || isTranslating.value,
  });

  const canBatchPublish = computed(() =>
    batch.selectedItems.value.some((item) => item.status !== "published"),
  );
  const canBatchUnpublish = computed(() =>
    batch.selectedItems.value.some((item) => item.status !== "draft"),
  );
  const selectedStaleCount = computed(
    () =>
      batch.selectedItems.value.filter((item) =>
        item.translations.some((tr) => isTranslationStale(tr)),
      ).length,
  );

  async function handleDelete(id: number) {
    const ok = await optimisticRemove(id, () => entriesApi.deleteEntry(id), {
      fallbackError: t("common.error"),
    });
    if (ok) batch.removeFromSelection(id);
  }

  async function runBatchEntries(action: EntryBatchAction) {
    const ids = batch.selectedItems.value.map((item) => item.id);
    if (ids.length === 0 || batch.effectiveBusy.value) return;
    batch.busy.value = true;
    try {
      const res = await entriesApi.batchEntries({ ids, action });
      const affected = new Set(res.affectedIds.length > 0 ? res.affectedIds : ids);
      const nowIso = new Date().toISOString();
      if (action === "delete") {
        items.value = items.value.filter((item) => !affected.has(item.id));
        toast.success(t("adminEntries.batchDeleted", { count: res.affectedCount }));
      } else if (action === "publish") {
        items.value = items.value.map((item) =>
          affected.has(item.id)
            ? {
                ...item,
                status: "published",
                publishedAt: item.publishedAt ?? nowIso,
                updatedAt: nowIso,
              }
            : item,
        );
        toast.success(t("adminEntries.batchPublished", { count: res.affectedCount }));
      } else if (action === "unpublish") {
        items.value = items.value.map((item) =>
          affected.has(item.id) ? { ...item, status: "draft", updatedAt: nowIso } : item,
        );
        toast.success(t("adminEntries.batchUnpublished", { count: res.affectedCount }));
      }
      batch.clearSelection();
    } catch (err) {
      toastApiError(err, t("common.error"));
    } finally {
      batch.busy.value = false;
    }
  }

  async function confirmBatchDelete() {
    const ok = await confirmDialog({
      title: t("adminConfirm.batchDeleteEntriesTitle"),
      description: t("adminConfirm.batchDeleteEntriesDesc", { count: batch.selectedCount.value }),
      confirmLabel: t("adminEntries.batchDelete"),
      cancelLabel: t("common.cancel"),
      tone: "danger",
    });
    if (ok) await runBatchEntries("delete");
  }

  async function confirmDelete(item: AdminEntryListItemDTO) {
    const title = item.translations[0]?.title || item.slug;
    const ok = await confirmDialog({
      title: t("adminConfirm.deleteEntryTitle"),
      description: t("adminConfirm.deleteEntryDesc", { title }),
      confirmLabel: t("common.delete"),
      cancelLabel: t("common.cancel"),
      tone: "danger",
    });
    if (ok) await handleDelete(item.id);
  }

  function getEntryMenuItems(item: AdminEntryListItemDTO): RinDropdownMenuItem[] {
    const menu: RinDropdownMenuItem[] = [];
    if (item.status === "published") {
      const publicPath = `/${item.type === "post" ? "post/" : ""}${item.slug}`;
      menu.push({
        id: "open",
        label: t("common.openInNewTab"),
        icon: ExternalLink,
        onSelect: () => {
          window.open(publicPath, "_blank", "noopener,noreferrer");
        },
      });
    }
    menu.push(
      {
        id: "translate",
        label: t("adminEntries.translateEntry"),
        icon: Languages,
        onSelect: () => openTranslateDialog([item]),
      },
      {
        id: "edit",
        label: t("common.edit"),
        icon: Pencil,
        onSelect: () => {
          void router.push(`/entries/${item.id}`);
        },
      },
      {
        id: "delete",
        label: t("common.delete"),
        icon: Trash2,
        tone: "danger",
        onSelect: () => {
          void confirmDelete(item);
        },
      },
    );
    return menu;
  }

  async function loadTranslateMeta() {
    try {
      const [bootstrap, statusRes] = await Promise.all([
        coreApi.getSiteBootstrap(),
        entriesApi.getBatchTranslateStatus(),
      ]);
      enabledLocales.value = bootstrap.site.i18n.enabledLocales;
      defaultLocale.value = bootstrap.site.i18n.defaultLocale;
      applyTranslateStatus(statusRes);
    } catch {
      // Ignore optional status bootstrap errors
    }
  }

  function openTranslateDialog(entries: AdminEntryListItemDTO[] = []) {
    scopedTranslateEntries.value = entries;
    translateDialogOpen.value = true;
  }

  async function handleBatchRerender(entryIds?: number[]) {
    await runBatchRerender(t, { entryIds, onComplete: loadEntries });
    if (entryIds?.length) batch.clearSelection();
  }

  return {
    t,
    batch,
    translateDialogOpen,
    scopedTranslateEntries,
    enabledLocales,
    defaultLocale,
    queueBound,
    translateJob,
    isTranslating,
    cancellingTranslate,
    translateDoneCount,
    translatePercent,
    canBatchPublish,
    canBatchUnpublish,
    selectedStaleCount,
    handleBatchTranslateStarted,
    cancelTranslation,
    runBatchEntries,
    confirmBatchDelete,
    getEntryMenuItems,
    loadTranslateMeta,
    openTranslateDialog,
    handleBatchRerender,
  };
}
