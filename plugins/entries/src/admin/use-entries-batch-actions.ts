import { coreApi, sessionState, useAdminI18n, useBatchSelection } from "@openrin/admin-runtime";
import { useAdminBatchDelete } from "@openrin/blog-admin";
import type { AdminEntryListItemDTO, EntryBatchAction } from "@openrin/blog-core/contracts";
import type { SupportedLocale } from "@openrin/contracts";
import { confirmDialog, type RinDropdownMenuItem } from "@openrin/ui";
import { Code2, ExternalLink, Languages, Pencil, ShieldCheck, Trash2 } from "lucide-vue-next";
import { computed, type Ref, ref } from "vue";
import { useRouter } from "vue-router";
import { applyEntryBatchAction, entriesApi } from "./api.ts";
import { useBatchTranslate } from "./use-batch-translate.ts";

export function useEntriesBatchActions(params: {
  items: Ref<AdminEntryListItemDTO[]>;
  loadEntries: (force?: boolean) => Promise<void>;
  optimisticRemove: (
    id: number,
    removeFn: () => Promise<unknown>,
    opts?: { fallbackError?: string },
  ) => Promise<boolean>;
  onAfterDelete?: (deletedCount: number) => Promise<void> | void;
}) {
  const router = useRouter();
  const { t } = useAdminI18n();
  const { items, loadEntries, optimisticRemove, onAfterDelete } = params;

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
    isBusy: () => isTranslating.value,
  });

  const isAdminUser = computed(() => sessionState.user?.role === "admin");
  const canBatchPublish = computed(() =>
    batch.selectedItems.value.some((item) => item.status !== "published"),
  );
  const canBatchUnpublish = computed(() =>
    batch.selectedItems.value.some((item) => item.status !== "draft"),
  );
  const canBatchPin = computed(() => batch.selectedItems.value.some((item) => !item.pinned));
  const canBatchUnpin = computed(() => batch.selectedItems.value.some((item) => item.pinned));
  const canBatchEnableRawHtml = computed(
    () => isAdminUser.value && batch.selectedItems.value.some((item) => !item.allowRawHtml),
  );
  const canBatchDisableRawHtml = computed(
    () => isAdminUser.value && batch.selectedItems.value.some((item) => item.allowRawHtml),
  );

  async function handleDelete(id: number) {
    const ok = await optimisticRemove(id, () => entriesApi.deleteEntry(id), {
      fallbackError: t("common.error"),
    });
    if (ok) {
      batch.removeFromSelection(id);
      await onAfterDelete?.(1);
    }
  }

  const { runBatchMutation } = useAdminBatchDelete<
    AdminEntryListItemDTO,
    { affectedIds: number[]; affectedCount: number }
  >();

  const BATCH_SUCCESS_KEYS = {
    publish: "adminEntries.batchPublished",
    unpublish: "adminEntries.batchUnpublished",
    pin: "adminEntries.batchPinned",
    unpin: "adminEntries.batchUnpinned",
    enableRawHtml: "adminEntries.batchRawHtmlEnabled",
    disableRawHtml: "adminEntries.batchRawHtmlDisabled",
    delete: "adminEntries.batchDeleted",
  } as const;

  async function runBatchEntries(action: EntryBatchAction) {
    await runBatchMutation({
      items,
      batch,
      execute: (ids) => entriesApi.batchEntries({ ids, action }),
      applyResult: (res, affected) => {
        if (res.affectedCount === 0) return;
        const nowIso = new Date().toISOString();
        items.value =
          action === "delete"
            ? items.value.filter((item) => !affected.has(item.id))
            : items.value.map((item) =>
                affected.has(item.id) ? applyEntryBatchAction(item, action, nowIso) : item,
              );
      },
      successMessage: (res) =>
        res.affectedCount > 0 ? t(BATCH_SUCCESS_KEYS[action], { count: res.affectedCount }) : null,
      onAfterSuccess: async (res, affected) => {
        if (action === "delete") {
          await onAfterDelete?.(res.affectedCount || affected.size);
        } else if (res.affectedCount === 0 || action === "pin" || action === "unpin") {
          await loadEntries(true);
        }
      },
      errorMessage: () => t("common.error"),
    });
  }

  async function confirmBatchEnableRawHtml() {
    const targetCount = batch.selectedItems.value.filter((item) => !item.allowRawHtml).length;
    if (targetCount === 0) return;
    const ok = await confirmDialog({
      title: t("adminConfirm.batchEnableRawHtmlTitle"),
      description: t("adminConfirm.batchEnableRawHtmlDesc", { count: targetCount }),
      confirmLabel: t("adminEntries.batchEnableRawHtml"),
      cancelLabel: t("common.cancel"),
      tone: "danger",
    });
    if (ok) await runBatchEntries("enableRawHtml");
  }

  const batchMoreMenuItems = computed<RinDropdownMenuItem[]>(() => {
    const menu: RinDropdownMenuItem[] = [];
    if (canBatchEnableRawHtml.value) {
      menu.push({
        id: "enable-raw-html",
        label: t("adminEntries.batchEnableRawHtml"),
        icon: Code2,
        onSelect: () => {
          void confirmBatchEnableRawHtml();
        },
      });
    }
    if (canBatchDisableRawHtml.value) {
      menu.push({
        id: "disable-raw-html",
        label: t("adminEntries.batchDisableRawHtml"),
        icon: ShieldCheck,
        onSelect: () => {
          void runBatchEntries("disableRawHtml");
        },
      });
    }
    return menu;
  });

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
    canBatchPin,
    canBatchUnpin,
    batchMoreMenuItems,
    handleBatchTranslateStarted,
    cancelTranslation,
    runBatchEntries,
    confirmBatchDelete,
    getEntryMenuItems,
    loadTranslateMeta,
    openTranslateDialog,
  };
}
