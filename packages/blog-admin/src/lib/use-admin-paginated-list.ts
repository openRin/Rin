import { toastApiError, useCachedList } from "@openrin/admin-runtime";
import { computed, type Ref, ref, watch } from "vue";

export interface PaginatedResult<T> {
  items: T[];
  total?: number;
}

export interface ServerPaginatedListOptions<T extends { id: number }> {
  pageSize: number;
  peek: (limit: number, offset: number) => PaginatedResult<T> | null | undefined;
  fetch: (limit: number, offset: number, force?: boolean) => Promise<PaginatedResult<T>>;
  errorMessage: () => string;
  onPageChange?: () => void;
  /** Pass true when shrinking a page should force-bypass cache to refill. */
  refillForce?: boolean;
  /** Optionally hydrate from peek cache before each `goToPage` fetch. */
  hydrateOnPageChange?: boolean;
  /** Optionally swallow/toast error inside `goToPage`. */
  catchPageChangeError?: () => string;
}

export interface ClientPaginatedListOptions<T> {
  pageSize: number;
  sourceItems: Ref<T[]>;
  onPageChange?: () => void;
}

export interface ServerPaginatedListResult<T> {
  page: Ref<number>;
  total: Ref<number>;
  totalPages: Ref<number>;
  offsetForPage: () => number;
  items: Ref<T[]>;
  loading: Ref<boolean>;
  hasLoaded: Ref<boolean>;
  hydrateFromPeek: () => boolean;
  load: (force?: boolean) => Promise<void>;
  optimisticRemove: ReturnType<typeof useCachedList<T & { id: number }>>["optimisticRemove"];
  goToPage: (nextPage: number) => Promise<void>;
  handleAfterShrink: (removedCount: number) => Promise<void>;
}

export interface ClientPaginatedListResult<T> {
  page: Ref<number>;
  total: Ref<number>;
  totalPages: Ref<number>;
  pagedItems: Ref<T[]>;
  goToPage: (nextPage: number) => void;
}

export function useAdminPaginatedList<T extends { id: number }>(
  options: ServerPaginatedListOptions<T>,
): ServerPaginatedListResult<T>;
export function useAdminPaginatedList<T>(
  options: ClientPaginatedListOptions<T>,
): ClientPaginatedListResult<T>;
export function useAdminPaginatedList<T>(
  options: ServerPaginatedListOptions<T & { id: number }> | ClientPaginatedListOptions<T>,
): ServerPaginatedListResult<T> | ClientPaginatedListResult<T> {
  const { pageSize, onPageChange } = options;
  const page = ref(1);

  const clampPage = (nextPage: number, totalPagesVal: number) =>
    Math.max(1, Math.min(totalPagesVal, Math.floor(nextPage)));

  if ("sourceItems" in options && options.sourceItems) {
    const { sourceItems } = options;
    const total = computed(() => sourceItems.value.length);
    const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize)));
    const pagedItems = computed(() => {
      const start = (page.value - 1) * pageSize;
      return sourceItems.value.slice(start, start + pageSize);
    });

    watch(total, () => {
      if (page.value > totalPages.value) page.value = totalPages.value;
    });

    function goToPage(nextPage: number) {
      const clamped = clampPage(nextPage, totalPages.value);
      if (clamped === page.value) return;
      page.value = clamped;
      onPageChange?.();
    }

    return { page, total, totalPages, pagedItems, goToPage };
  }

  const serverOpts = options as ServerPaginatedListOptions<T & { id: number }>;
  const total = ref(0);
  const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize)));
  const offsetForPage = () => (page.value - 1) * pageSize;

  const list = useCachedList<T & { id: number }>({
    peek: () => {
      const cached = serverOpts.peek(pageSize, offsetForPage());
      if (cached) total.value = cached.total ?? cached.items.length;
      return cached?.items;
    },
    fetch: async (force?: boolean) => {
      const res = await serverOpts.fetch(pageSize, offsetForPage(), force);
      total.value = res.total ?? res.items.length;
      return res.items;
    },
    errorMessage: serverOpts.errorMessage,
  });

  async function goToPage(nextPage: number) {
    const clamped = clampPage(nextPage, totalPages.value);
    if (clamped === page.value) return;
    page.value = clamped;
    onPageChange?.();
    if (serverOpts.hydrateOnPageChange) list.hydrateFromPeek();
    if (serverOpts.catchPageChangeError) {
      try {
        await list.load();
      } catch (err) {
        toastApiError(err, serverOpts.catchPageChangeError());
        list.loading.value = false;
      }
      return;
    }
    await list.load();
  }

  async function handleAfterShrink(removedCount: number) {
    total.value = Math.max(0, total.value - removedCount);
    if (list.items.value.length === 0 && page.value > 1) {
      await goToPage(page.value - 1);
    } else if (total.value > list.items.value.length && list.items.value.length < pageSize) {
      await list.load(serverOpts.refillForce);
    }
  }

  return {
    page,
    total,
    totalPages,
    offsetForPage,
    items: list.items,
    loading: list.loading,
    hasLoaded: list.hasLoaded,
    hydrateFromPeek: list.hydrateFromPeek,
    load: list.load,
    optimisticRemove: list.optimisticRemove,
    goToPage,
    handleAfterShrink,
  };
}
