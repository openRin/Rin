import { type Ref, ref } from "vue";
import { toastApiError } from "../lib/ui-utils.ts";

export interface UseCachedListOptions<T> {
  peek?: () => T[] | undefined;
  fetch: (force?: boolean) => Promise<T[]>;
  errorMessage: () => string;
  getId?: (item: T) => number | string;
}

export function useCachedList<T>(options: UseCachedListOptions<T>) {
  const items = ref<T[]>([]) as Ref<T[]>;
  const loading = ref(true);
  const hasLoaded = ref(false);
  let loadSeq = 0;

  function hydrateFromPeek(): boolean {
    const cached = options.peek?.();
    if (cached) {
      items.value = cached;
      loading.value = false;
      hasLoaded.value = true;
      return true;
    }
    return false;
  }

  hydrateFromPeek();

  async function load(force = false): Promise<void> {
    const seq = ++loadSeq;
    loading.value = true;
    try {
      const next = await options.fetch(force);
      if (seq !== loadSeq) return;
      items.value = next;
      hasLoaded.value = true;
    } catch (err) {
      if (seq !== loadSeq) return;
      toastApiError(err, options.errorMessage());
    } finally {
      if (seq === loadSeq) {
        loading.value = false;
      }
    }
  }

  async function optimisticRemove(
    id: number | string,
    removeFn: () => Promise<unknown>,
    removeOptions?: {
      fallbackError?: string;
      onOptimistic?: (removed: T) => void;
      onRollback?: (removed: T) => void;
    },
  ): Promise<boolean> {
    const getId = options.getId ?? ((item: T) => (item as unknown as { id: number | string }).id);
    const idx = items.value.findIndex((item) => getId(item) === id);
    if (idx === -1) return false;
    const removed = items.value[idx];
    if (!removed) return false;

    const prev = items.value;
    items.value = prev.filter((_, i) => i !== idx);
    removeOptions?.onOptimistic?.(removed);

    try {
      await removeFn();
      return true;
    } catch (err) {
      if (!items.value.some((item) => getId(item) === id)) {
        const next = [...items.value];
        next.splice(Math.min(idx, next.length), 0, removed);
        items.value = next;
      }
      removeOptions?.onRollback?.(removed);
      toastApiError(err, removeOptions?.fallbackError ?? options.errorMessage());
      return false;
    }
  }

  return {
    items,
    loading,
    hasLoaded,
    hydrateFromPeek,
    load,
    optimisticRemove,
  };
}
