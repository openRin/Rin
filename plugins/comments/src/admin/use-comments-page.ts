import {
  toastApiError,
  useAdminI18n,
  useBatchSelection,
  useCachedList,
  useTopbarPublicLink,
} from "@openrin/admin-runtime";
import type {
  AdminCommentDTO,
  AdminCommentEntrySummaryDTO,
  CommentStatus,
} from "@openrin/blog-core/contracts";
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { commentsApi } from "./api.ts";
import { useCommentsActions } from "./use-comments-actions.ts";

export const ADMIN_COMMENTS_PAGE_SIZE = 20;

export function useCommentsPage() {
  const { t } = useAdminI18n();
  const route = useRoute();
  const router = useRouter();
  const filter = ref<"" | CommentStatus>("");
  const page = ref(1);
  const total = ref(0);
  const totalPages = computed(() => Math.max(1, Math.ceil(total.value / ADMIN_COMMENTS_PAGE_SIZE)));
  const offsetForPage = () => (page.value - 1) * ADMIN_COMMENTS_PAGE_SIZE;

  const selectedEntryId = computed<number | null>(() => {
    const raw = route.query.entryId;
    const parsed = typeof raw === "string" ? Number.parseInt(raw, 10) : Number.NaN;
    return Number.isFinite(parsed) && parsed >= 1 ? parsed : null;
  });

  const viewMode = computed<"all" | "entries">(() => {
    if (selectedEntryId.value !== null) return "all";
    return route.query.view === "entries" ? "entries" : "all";
  });

  const {
    items,
    loading,
    hasLoaded,
    hydrateFromPeek,
    load: fetchComments,
    optimisticRemove,
  } = useCachedList<AdminCommentDTO>({
    peek: () => {
      const cached = commentsApi.peekAdminComments({
        status: filter.value || undefined,
        entryId: selectedEntryId.value ?? undefined,
        limit: ADMIN_COMMENTS_PAGE_SIZE,
        offset: offsetForPage(),
      });
      if (cached) total.value = cached.total ?? cached.items.length;
      return cached?.items;
    },
    fetch: async () => {
      const res = await commentsApi.listAdminComments({
        status: filter.value || undefined,
        entryId: selectedEntryId.value ?? undefined,
        limit: ADMIN_COMMENTS_PAGE_SIZE,
        offset: offsetForPage(),
      });
      total.value = res.total ?? res.items.length;
      return res.items;
    },
    errorMessage: () => t("adminComments.loadFailed"),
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
    if (activeEntrySummary.value) {
      const slug = encodeURIComponent(activeEntrySummary.value.entrySlug);
      return activeEntrySummary.value.entryType === "page" ? `/${slug}` : `/post/${slug}`;
    }
    const first = items.value.find((item) => item.entryId === selectedEntryId.value);
    if (!first?.entrySlug) return null;
    const slug = encodeURIComponent(first.entrySlug);
    return first.entryType === "page" ? `/${slug}` : `/post/${slug}`;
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

  async function goToPage(nextPage: number) {
    const clamped = Math.max(1, Math.min(totalPages.value, Math.floor(nextPage)));
    if (clamped === page.value) return;
    page.value = clamped;
    batch.clearSelection();
    await load();
  }

  async function handleAfterListShrink(removedCount: number) {
    total.value = Math.max(0, total.value - removedCount);
    if (items.value.length === 0 && page.value > 1) {
      await goToPage(page.value - 1);
    } else if (total.value > items.value.length && items.value.length < ADMIN_COMMENTS_PAGE_SIZE) {
      await load();
    }
  }

  function selectFilter(tab: "" | CommentStatus) {
    filter.value = tab;
    page.value = 1;
    batch.clearSelection();
    void load();
  }

  function switchViewMode(mode: "all" | "entries") {
    batch.clearSelection();
    void router.push(
      mode === "entries"
        ? { path: "/comments", query: { view: "entries" } }
        : { path: "/comments" },
    );
  }

  function openEntryComments(entryId: number) {
    batch.clearSelection();
    void router.push({ path: "/comments", query: { entryId: String(entryId) } });
  }

  function onEntryDropdownChange(value: string) {
    batch.clearSelection();
    void router.push(
      value ? { path: "/comments", query: { entryId: value } } : { path: "/comments" },
    );
  }

  function backFromEntryFilter() {
    batch.clearSelection();
    void router.push({ path: "/comments", query: { view: "entries" } });
  }

  function openEntryEditor(entryId: number) {
    void router.push(`/entries/${entryId}`);
  }

  watch(
    [selectedEntryId, viewMode],
    ([entryId, mode]) => {
      page.value = 1;
      batch.clearSelection();
      if (mode === "entries") {
        void loadEntrySummaries();
      } else {
        void load();
        if (entryId !== null) void loadEntrySummaries();
      }
    },
    { flush: "post" },
  );

  onMounted(() => {
    if (viewMode.value === "entries") {
      void loadEntrySummaries();
    } else {
      void load();
      if (selectedEntryId.value !== null) void loadEntrySummaries();
    }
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
