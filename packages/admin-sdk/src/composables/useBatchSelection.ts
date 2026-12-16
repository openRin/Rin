import {
  type ComputedRef,
  computed,
  getCurrentInstance,
  onMounted,
  onUnmounted,
  type Ref,
  ref,
  watch,
} from "vue";

export interface UseBatchSelectionOptions {
  isBusy?: () => boolean;
}

const INTERACTIVE_SELECTOR =
  'a, button, input, textarea, select, label, [role="button"], [role="checkbox"], [role="menuitem"]';

export function useBatchSelection<T extends { id: number | string }>(
  items: Ref<readonly T[]> | ComputedRef<readonly T[]>,
  options?: UseBatchSelectionOptions,
) {
  type Id = T["id"];

  const selecting = ref(false);
  const selectedIds = ref<Set<Id>>(new Set()) as Ref<Set<Id>>;
  const lastToggledId = ref<Id | null>(null) as Ref<Id | null>;
  const busy = ref(false);

  const effectiveBusy = computed(() => busy.value || Boolean(options?.isBusy?.()));
  const selectedItems = computed(() =>
    items.value.filter((item) => selectedIds.value.has(item.id)),
  );
  const selectedCount = computed(() => selectedItems.value.length);
  const allSelected = computed(
    () => items.value.length > 0 && selectedCount.value === items.value.length,
  );
  const someSelected = computed(
    () => selectedCount.value > 0 && selectedCount.value < items.value.length,
  );
  const hasSelection = computed(() => selecting.value && selectedCount.value > 0);

  function isSelected(id: Id): boolean {
    return selectedIds.value.has(id);
  }

  function clearSelection(): void {
    if (selectedIds.value.size === 0 && lastToggledId.value === null) return;
    selectedIds.value = new Set();
    lastToggledId.value = null;
  }

  function enterSelection(): void {
    if (items.value.length === 0) return;
    selecting.value = true;
  }

  function exitSelection(): void {
    clearSelection();
    selecting.value = false;
  }

  function toggleSelectionMode(): void {
    if (selecting.value) {
      exitSelection();
    } else {
      enterSelection();
    }
  }

  function toggleItem(id: Id, checked?: boolean, event?: MouseEvent): void {
    if (!selecting.value) {
      selecting.value = true;
    }
    const nextChecked = checked ?? !selectedIds.value.has(id);
    const next = new Set(selectedIds.value);

    if (event?.shiftKey && lastToggledId.value !== null && lastToggledId.value !== id) {
      const startIdx = items.value.findIndex((item) => item.id === lastToggledId.value);
      const endIdx = items.value.findIndex((item) => item.id === id);
      if (startIdx !== -1 && endIdx !== -1) {
        const [lo, hi] = startIdx < endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
        for (let i = lo; i <= hi; i++) {
          const row = items.value[i];
          if (!row) continue;
          if (nextChecked) next.add(row.id);
          else next.delete(row.id);
        }
        selectedIds.value = next;
        lastToggledId.value = id;
        return;
      }
    }

    if (nextChecked) next.add(id);
    else next.delete(id);
    selectedIds.value = next;
    lastToggledId.value = id;
  }

  function handleItemClick(id: Id, event: MouseEvent): void {
    if (!selecting.value || effectiveBusy.value) return;
    const target = event.target as { closest?: (selector: string) => unknown } | null;
    if (target && typeof target.closest === "function" && target.closest(INTERACTIVE_SELECTOR)) {
      return;
    }
    if (event.shiftKey) {
      event.preventDefault();
    }
    toggleItem(id, !selectedIds.value.has(id), event);
  }

  function toggleAll(): void {
    if (!selecting.value) {
      selecting.value = true;
    }
    if (allSelected.value) {
      clearSelection();
    } else {
      selectedIds.value = new Set(items.value.map((item) => item.id));
      lastToggledId.value = null;
    }
  }

  function removeFromSelection(id: Id): void {
    if (!selectedIds.value.has(id)) return;
    const next = new Set(selectedIds.value);
    next.delete(id);
    selectedIds.value = next;
    if (lastToggledId.value === id) {
      lastToggledId.value = null;
    }
  }

  function pruneSelection(): void {
    if (items.value.length === 0) {
      if (selecting.value) exitSelection();
      else clearSelection();
      return;
    }
    if (selectedIds.value.size === 0) return;
    const visible = new Set(items.value.map((item) => item.id));
    let changed = false;
    const next = new Set<Id>();
    for (const id of selectedIds.value) {
      if (visible.has(id)) {
        next.add(id);
      } else {
        changed = true;
      }
    }
    if (changed) {
      selectedIds.value = next;
    }
    if (lastToggledId.value !== null && !visible.has(lastToggledId.value)) {
      lastToggledId.value = null;
    }
  }

  watch([items, () => items.value.length], () => {
    pruneSelection();
  });

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key !== "Escape" || effectiveBusy.value) return;
    if (!selecting.value && selectedIds.value.size === 0) return;
    if (typeof document !== "undefined" && document.querySelector('[role="dialog"]')) return;
    if (selectedIds.value.size > 0) {
      clearSelection();
    } else {
      selecting.value = false;
    }
  }

  if (typeof window !== "undefined" && getCurrentInstance()) {
    onMounted(() => {
      window.addEventListener("keydown", onKeyDown);
    });
    onUnmounted(() => {
      window.removeEventListener("keydown", onKeyDown);
    });
  }

  return {
    selecting,
    selectedIds,
    lastToggledId,
    busy,
    effectiveBusy,
    selectedItems,
    selectedCount,
    allSelected,
    someSelected,
    hasSelection,
    isSelected,
    enterSelection,
    exitSelection,
    toggleSelectionMode,
    clearSelection,
    toggleItem,
    handleItemClick,
    toggleAll,
    removeFromSelection,
    pruneSelection,
  };
}
