import {
  coreApi,
  toastApiError,
  useAdminI18n,
  useBatchSelection,
  useTopbarPublicLink,
} from "@openrin/admin-runtime";
import { useAdminPaginatedList } from "@openrin/blog-admin";
import type {
  AdminCommentDTO,
  AdminCommentEntrySummaryDTO,
  CommentStatus,
} from "@openrin/blog-core/contracts";
import { resolveEffectiveTimeZone } from "@openrin/contracts/lite";
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { commentsApi } from "./api.ts";
import { entryPublicHref, resolveBrowserTimeZone } from "./helpers.ts";
import { useCommentsActions } from "./use-comments-actions.ts";

export const ADMIN_COMMENTS_PAGE_SIZE = 20;

export function useCommentsPage() {
  const { t } = useAdminI18n();
  const route = useRoute();
  const router = useRouter();
  const filter = ref<"" | CommentStatus>("");

  function readCachedTimeZone(): string {
    const cached = coreApi.peekSiteBootstrap()?.site ?? coreApi.peekAdminSettings();
    return cached?.i18n
      ? resolveEffectiveTimeZone(cached.i18n.timezone, cached.i18n.defaultLocale)
      : resolveBrowserTimeZone();
  }
  const siteTimeZone = ref<string>(readCachedTimeZone());

  const selectedEntryId = computed<number | null>(() => {
    const raw = route.query.entryId;
    const parsed = typeof raw === "string" ? Number.parseInt(raw, 10) : Number.NaN;
    return Number.isFinite(parsed) && parsed >= 1 ? parsed : null;
  });

  const viewMode = computed<"all" | "entries">(() => {
    if (selectedEntryId.value !== null) return "all";
    return route.query.view === "entries" ? "entries" : "all";
  });

  let clearSelection: () => void = () => {};
  const {
    page,
    total,
    totalPages,
    items,
    loading,
    hasLoaded,
    hydrateFromPeek,
    load: fetchComments,
    optimisticRemove,
    goToPage,
    handleAfterShrink: handleAfterListShrink,
  } = useAdminPaginatedList<AdminCommentDTO>({
    pageSize: ADMIN_COMMENTS_PAGE_SIZE,
    peek: (limit, offset) =>
      commentsApi.peekAdminComments({
        status: filter.value || undefined,
        entryId: selectedEntryId.value ?? undefined,
        limit,
        offset,
      }),
    fetch: (limit, offset) =>
      commentsApi.listAdminComments({
        status: filter.value || undefined,
        entryId: selectedEntryId.value ?? undefined,
        limit,
        offset,
      }),
    errorMessage: () => t("adminComments.loadFailed"),
    onPageChange: () => clearSelection(),
    hydrateOnPageChange: true,
  });

  const entrySummaries = ref<AdminCommentEntrySummaryDTO[]>(
    commentsApi.peekAdminCommentEntries()?.items ?? [],
  );
  const entriesLoading = ref(false);
  const entriesHasLoaded = ref(entrySummaries.value.length > 0);

  const activeEntrySummary = computed(() =>
    selectedEntryId.value === null
      ? null
      : (entrySummaries.value.find((e) => e.entryId === selectedEntryId.value) ?? null),
  );

  const activeEntryTitle = computed(() => {
    if (activeEntrySummary.value) return activeEntrySummary.value.entryTitle;
    const first = items.value.find((item) => item.entryId === selectedEntryId.value);
    return first?.entryTitle ?? (selectedEntryId.value ? `#${selectedEntryId.value}` : "");
  });

  const activeEntryPublicHref = computed<string | null>(() => {
    if (selectedEntryId.value === null) return null;
    const source =
      activeEntrySummary.value ??
      items.value.find((item) => item.entryId === selectedEntryId.value);
    return source?.entrySlug ? entryPublicHref(source.entrySlug, source.entryType) : null;
  });

  useTopbarPublicLink(() => {
    const href = activeEntryPublicHref.value;
    if (!href) return null;
    return {
      href,
      label: t("adminComments.viewEntry"),
      title: activeEntryTitle.value || t("adminComments.viewEntry"),
      icon: "external-link",
    };
  });

  const entrySelectOptions = computed(() => [
    { value: "", label: t("adminComments.allEntries") },
    ...entrySummaries.value.map((e) => ({
      value: String(e.entryId),
      label: `${e.entryTitle} (${e.totalCount})`,
    })),
  ]);

  const batch = useBatchSelection(items);
  clearSelection = batch.clearSelection;
  const canBatchApprove = computed(() =>
    batch.selectedItems.value.some((item) => item.status !== "approved"),
  );
  const canBatchReject = computed(() =>
    batch.selectedItems.value.some((item) => item.status !== "rejected"),
  );

  function statusLabel(status: CommentStatus): string {
    switch (status) {
      case "approved":
        return t("adminComments.approved");
      case "rejected":
        return t("adminComments.rejected");
      default:
        return t("adminComments.pending");
    }
  }

  async function load() {
    hydrateFromPeek();
    await fetchComments();
    batch.pruneSelection();
  }

  async function loadEntrySummaries(force = false) {
    const peeked = commentsApi.peekAdminCommentEntries();
    if (peeked && !force) {
      entrySummaries.value = peeked.items;
      entriesHasLoaded.value = true;
    } else if (!entriesHasLoaded.value) {
      entriesLoading.value = true;
    }
    try {
      const res = await commentsApi.listAdminCommentEntries(force);
      entrySummaries.value = res.items;
      entriesHasLoaded.value = true;
    } catch (err) {
      toastApiError(err, t("adminComments.loadFailed"));
    } finally {
      entriesLoading.value = false;
    }
  }

  function selectFilter(tab: "" | CommentStatus) {
    filter.value = tab;
    page.value = 1;
    batch.clearSelection();
    void load();
  }

  const navigate = (query?: Record<string, string>) => {
    batch.clearSelection();
    void router.push(query ? { path: "/comments", query } : { path: "/comments" });
  };
  const switchViewMode = (mode: "all" | "entries") =>
    navigate(mode === "entries" ? { view: "entries" } : undefined);
  const openEntryComments = (entryId: number) => navigate({ entryId: String(entryId) });
  const onEntryDropdownChange = (value: string) => navigate(value ? { entryId: value } : undefined);
  const backFromEntryFilter = () => navigate({ view: "entries" });
  const openEntryEditor = (entryId: number) => void router.push(`/entries/${entryId}`);

  const syncViewData = (entryId: number | null, mode: "all" | "entries") => {
    if (mode === "entries") {
      void loadEntrySummaries();
    } else {
      void load();
      if (entryId !== null) void loadEntrySummaries();
    }
  };

  watch(
    [selectedEntryId, viewMode],
    ([entryId, mode]) => {
      page.value = 1;
      batch.clearSelection();
      syncViewData(entryId, mode);
    },
    { flush: "post" },
  );

  onMounted(() => {
    void coreApi
      .getSiteBootstrap()
      .then((res) => {
        siteTimeZone.value = resolveEffectiveTimeZone(
          res.site.i18n.timezone,
          res.site.i18n.defaultLocale,
        );
      })
      .catch(() => {});
    syncViewData(selectedEntryId.value, viewMode.value);
  });

  const actions = useCommentsActions({
    t,
    items,
    filter,
    selectedEntryId,
    batch,
    optimisticRemove,
    loadEntrySummaries,
    onAfterListShrink: handleAfterListShrink,
  });

  return {
    t,
    siteTimeZone,
    filter,
    page,
    total,
    totalPages,
    selectedEntryId,
    viewMode,
    items,
    loading,
    hasLoaded,
    entrySummaries,
    entriesLoading,
    entriesHasLoaded,
    activeEntrySummary,
    activeEntryTitle,
    entrySelectOptions,
    batch,
    canBatchApprove,
    canBatchReject,
    statusLabel,
    goToPage,
    selectFilter,
    switchViewMode,
    openEntryComments,
    onEntryDropdownChange,
    backFromEntryFilter,
    openEntryEditor,
    ...actions,
  };
}
