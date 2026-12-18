import { toastApiError, useAdminI18n } from "@openrin/admin-runtime";
import { LOCALE_LABELS, type SupportedLocale } from "@openrin/contracts";
import { confirmDialog, type RinSegmentedOption, toast } from "@openrin/ui";
import { computed, onScopeDispose, type Ref, ref, watch } from "vue";
import type { RevisionDetailDTO, RevisionListItemDTO } from "../server/types.ts";
import { revisionsApi } from "./api.ts";
import { diffLines } from "./diff-lines.ts";

export interface UseRevisionsDialogProps {
  readonly entryId: number;
  readonly locale: string;
  readonly currentTitle: string;
  readonly currentSummary: string;
  readonly currentContentMd: string;
  readonly reloadEntry?: () => Promise<void> | void;
}

export function useRevisionsDialog(props: UseRevisionsDialogProps, open: Ref<boolean>) {
  const { t, locale: adminLocale } = useAdminI18n();

  const items = ref<RevisionListItemDTO[]>([]);
  const loadingList = ref(false);
  const selectedId = ref<number | null>(null);
  const selectedDetail = ref<RevisionDetailDTO | null>(null);
  const loadingDetail = ref(false);
  const restoring = ref(false);
  const deleting = ref(false);
  const viewMode = ref<"diff" | "preview">("diff");

  const detailCache = new Map<number, RevisionDetailDTO>();
  let listRequestSeq = 0;
  let detailRequestSeq = 0;

  function resetState() {
    listRequestSeq += 1;
    detailRequestSeq += 1;
    detailCache.clear();
    items.value = [];
    selectedId.value = null;
    selectedDetail.value = null;
    loadingList.value = false;
    loadingDetail.value = false;
  }

  const localeLabel = computed(
    () => LOCALE_LABELS[props.locale as SupportedLocale] ?? props.locale,
  );
  const viewOptions = computed<RinSegmentedOption[]>(() => [
    { value: "diff", label: t("revisions.tabDiff") },
    { value: "preview", label: t("revisions.tabPreview") },
  ]);
  const contentDiff = computed(() =>
    selectedDetail.value ? diffLines(selectedDetail.value.contentMd, props.currentContentMd) : null,
  );
  const titleChanged = computed(() =>
    Boolean(selectedDetail.value && selectedDetail.value.title !== props.currentTitle),
  );
  const summaryChanged = computed(() =>
    Boolean(selectedDetail.value && selectedDetail.value.summary !== props.currentSummary),
  );
  const isIdenticalToCurrent = computed(() => {
    if (!selectedDetail.value || !contentDiff.value) return false;
    return (
      !titleChanged.value &&
      !summaryChanged.value &&
      contentDiff.value.added === 0 &&
      contentDiff.value.removed === 0
    );
  });

  function formatTimestamp(iso: string): string {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso;
    const sameYear = date.getFullYear() === new Date().getFullYear();
    return new Intl.DateTimeFormat(adminLocale.value, {
      ...(sameYear ? {} : { year: "numeric" }),
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
  }

  function reasonLabel(reason: string): string {
    return reason === "before-restore"
      ? t("revisions.reasonBeforeRestore")
      : t("revisions.reasonSave");
  }

  function reasonTone(reason: string): "warning" | "muted" {
    return reason === "before-restore" ? "warning" : "muted";
  }

  async function selectRevision(revId: number) {
    const reqSeq = ++detailRequestSeq;
    const entryId = props.entryId;
    selectedId.value = revId;
    const cached = detailCache.get(revId);
    if (cached) {
      loadingDetail.value = false;
      selectedDetail.value = cached;
      return;
    }
    loadingDetail.value = true;
    selectedDetail.value = null;
    try {
      const detail = await revisionsApi.getRevision(entryId, revId);
      if (reqSeq !== detailRequestSeq) return;
      detailCache.set(revId, detail);
      selectedDetail.value = detail;
    } catch (err) {
      if (reqSeq === detailRequestSeq) {
        toastApiError(err, t("revisions.detailFailed"));
      }
    } finally {
      if (reqSeq === detailRequestSeq) {
        loadingDetail.value = false;
      }
    }
  }

  async function loadRevisions() {
    const reqSeq = ++listRequestSeq;
    detailRequestSeq += 1;
    const entryId = props.entryId;
    const locale = props.locale;
    detailCache.clear();
    items.value = [];
    selectedId.value = null;
    selectedDetail.value = null;
    loadingDetail.value = false;
    loadingList.value = true;
    try {
      const res = await revisionsApi.listRevisions(entryId, locale);
      if (reqSeq !== listRequestSeq) return;
      items.value = res.items;
      loadingList.value = false;
      if (res.items[0]) {
        void selectRevision(res.items[0].id);
      }
    } catch (err) {
      if (reqSeq === listRequestSeq) {
        loadingList.value = false;
        toastApiError(err, t("revisions.loadFailed"));
      }
    }
  }

  async function handleRestore() {
    if (!selectedDetail.value || restoring.value || deleting.value) return;
    const targetId = selectedDetail.value.id;
    const entryId = props.entryId;
    const ok = await confirmDialog({
      title: t("revisions.restoreConfirmTitle"),
      description: t("revisions.restoreConfirmDesc"),
      confirmLabel: t("revisions.restoreConfirmBtn"),
      cancelLabel: t("common.cancel"),
    });
    if (!ok) return;
    restoring.value = true;
    try {
      await revisionsApi.restoreRevision(entryId, targetId);
      await props.reloadEntry?.();
      toast.success(t("revisions.restoredToast"));
      open.value = false;
    } catch (err) {
      toastApiError(err, t("revisions.restoreFailed"));
    } finally {
      restoring.value = false;
    }
  }

  async function handleDelete() {
    if (!selectedDetail.value || deleting.value || restoring.value) return;
    const targetId = selectedDetail.value.id;
    const entryId = props.entryId;
    const ok = await confirmDialog({
      title: t("revisions.deleteConfirmTitle"),
      description: t("revisions.deleteConfirmDesc"),
      confirmLabel: t("common.delete"),
      cancelLabel: t("common.cancel"),
      tone: "danger",
    });
    if (!ok) return;
    deleting.value = true;
    try {
      await revisionsApi.deleteRevision(entryId, targetId);
      detailCache.delete(targetId);
      items.value = items.value.filter((item) => item.id !== targetId);
      toast.success(t("revisions.deletedToast"));
      if (items.value[0]) {
        await selectRevision(items.value[0].id);
      } else {
        detailRequestSeq += 1;
        selectedId.value = null;
        selectedDetail.value = null;
        loadingDetail.value = false;
      }
    } catch (err) {
      toastApiError(err, t("revisions.deleteFailed"));
    } finally {
      deleting.value = false;
    }
  }

  watch(
    [open, () => props.entryId, () => props.locale],
    ([isOpen]) => {
      if (isOpen) {
        void loadRevisions();
      } else {
        resetState();
      }
    },
    { immediate: true },
  );

  onScopeDispose(resetState);

  return {
    t,
    items,
    loadingList,
    selectedId,
    selectedDetail,
    loadingDetail,
    restoring,
    deleting,
    viewMode,
    localeLabel,
    viewOptions,
    contentDiff,
    titleChanged,
    summaryChanged,
    isIdenticalToCurrent,
    formatTimestamp,
    reasonLabel,
    reasonTone,
    selectRevision,
    handleRestore,
    handleDelete,
  };
}
