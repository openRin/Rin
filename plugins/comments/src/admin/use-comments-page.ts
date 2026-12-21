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

function parseStatusQuery(raw: unknown): "" | CommentStatus {
  return raw === "pending" || raw === "approved" || raw === "rejected" ? raw : "";
}

export function useCommentsPage() {
  const { t } = useAdminI18n();
  const route = useRoute();
  const router = useRouter();
  const filter = ref<"" | CommentStatus>(parseStatusQuery(route.query.status));
  const pendingCount = ref(0);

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
    peek: (limit, offset) => {
      const peeked = commentsApi.peekAdminComments({
        status: filter.value || undefined,
        entryId: selectedEntryId.value ?? undefined,
        limit,
        offset,
      });
      if (typeof peeked?.pendingCount === "number") {
        pendingCount.value = peeked.pendingCount;
      }
      return peeked;
    },
    fetch: async (limit, offset) => {
      const res = await commentsApi.listAdminComments({
        status: filter.value || undefined,
        entryId: selectedEntryId.value ?? undefined,
        limit,
        offset,
      });
      if (typeof res.pendingCount === "number") {
        pendingCount.value = res.pendingCount;
      }
      return res;
    },
    errorMessage: () => t("adminComments.loadFailed"),
    onPageChange: () => clearSelection(),
    hydrateOnPageChange: true,
  });

  const entriesPage = ref(1);
  const getEntriesQueryParams = () =>
    selectedEntryId.value !== null
      ? { limit: 100, offset: 0 }
      : {
          limit: ADMIN_COMMENTS_PAGE_SIZE,
          offset: (entriesPage.value - 1) * ADMIN_COMMENTS_PAGE_SIZE,
        };
  const initialEntriesPeek = commentsApi.peekAdminCommentEntries(getEntriesQueryParams());
  const entrySummaries = ref<AdminCommentEntrySummaryDTO[]>(initialEntriesPeek?.items ?? []);
  const entriesTotal = ref(initialEntriesPeek?.total ?? initialEntriesPeek?.items.length ?? 0);
  const entriesTotalPages = computed(() =>
    Math.max(1, Math.ceil(entriesTotal.value / ADMIN_COMMENTS_PAGE_SIZE)),
  );
  const entriesLoading = ref(false);
  const entriesHasLoaded = ref(Boolean(initialEntriesPeek));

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
    const query = getEntriesQueryParams();
    const peeked = commentsApi.peekAdminCommentEntries(query);
    if (peeked && !force) {
      entrySummaries.value = peeked.items;
      entriesTotal.value = peeked.total ?? peeked.items.length;
      entriesHasLoaded.value = true;
    } else if (!entriesHasLoaded.value) {
      entriesLoading.value = true;
    }
    try {
      const res = await commentsApi.listAdminCommentEntries(query, force);
      entrySummaries.value = res.items;
      entriesTotal.value = res.total ?? res.items.length;
      entriesHasLoaded.value = true;
      if (
        selectedEntryId.value === null &&
        res.items.length === 0 &&
        entriesTotal.value > 0 &&
        entriesPage.value > entriesTotalPages.value
      ) {
        entriesPage.value = entriesTotalPages.value;
        await loadEntrySummaries(true);
      }
    } catch (err) {
      toastApiError(err, t("adminComments.loadFailed"));
    } finally {
      entriesLoading.value = false;
    }
  }

  async function goToEntriesPage(nextPage: number) {
    const clamped = Math.max(1, Math.min(entriesTotalPages.value, nextPage));
    if (clamped === entriesPage.value) return;
    entriesPage.value = clamped;
    await loadEntrySummaries();
  }

  function selectFilter(tab: "" | CommentStatus) {
    filter.value = tab;
    page.value = 1;
    batch.clearSelection();
    const nextQuery: Record<string, string> = {};
    if (selectedEntryId.value !== null) nextQuery.entryId = String(selectedEntryId.value);
    if (tab) nextQuery.status = tab;
    if (parseStatusQuery(route.query.status) !== tab) {
      void router.replace({ path: "/comments", query: nextQuery });
    }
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
    () => route.query.status,
    (rawStatus) => {
      const nextFilter = parseStatusQuery(rawStatus);
      if (nextFilter === filter.value) return;
      filter.value = nextFilter;
      page.value = 1;
      batch.clearSelection();
      if (viewMode.value === "all") void load();
    },
  );

  watch(
    activeEntrySummary,
    (summary) => {
      if (selectedEntryId.value !== null && summary) {
        pendingCount.value = summary.pendingCount;
      }
    },
    { flush: "post" },
  );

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
    onPendingCountDelta: (delta) => {
      pendingCount.value = Math.max(0, pendingCount.value + delta);
    },
  });

  return {
    t,
    siteTimeZone,
    filter,
    pendingCount,
    page,
    total,
    totalPages,
    selectedEntryId,
    viewMode,
    items,
    loading,
    hasLoaded,
    entrySummaries,
    entriesPage,
    entriesTotal,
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
    goToEntriesPage,
    selectFilter,
    switchViewMode,
    openEntryComments,
    onEntryDropdownChange,
    backFromEntryFilter,
    openEntryEditor,
    ...actions,
  };
}
