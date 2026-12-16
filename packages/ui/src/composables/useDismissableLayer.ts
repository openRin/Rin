import { type ComputedRef, onBeforeUnmount, type Ref, watch } from "vue";

export interface UseDismissableLayerOptions {
  open: Ref<boolean> | ComputedRef<boolean>;
  refs: ReadonlyArray<Ref<HTMLElement | null>>;
  onDismiss: (reason: "outside" | "escape") => void;
  closeOnEscape?: boolean;
  capturePointerDown?: boolean;
}

export function useDismissableLayer(options: UseDismissableLayerOptions): void {
  const closeOnEscape = options.closeOnEscape ?? true;
  const capturePointerDown = options.capturePointerDown ?? true;

  function handlePointerDown(event: PointerEvent) {
    if (!options.open.value) return;
    const target = event.target as Node | null;
    if (!target) return;
    for (const r of options.refs) {
      if (r.value?.contains(target)) {
        return;
      }
    }
    options.onDismiss("outside");
  }

  function handleKeydown(event: KeyboardEvent) {
    if (!options.open.value) return;
    if (event.key === "Escape") {
      options.onDismiss("escape");
    }
  }

  function addListeners() {
    if (typeof window === "undefined") return;
    window.addEventListener("pointerdown", handlePointerDown, capturePointerDown);
    if (closeOnEscape) {
      window.addEventListener("keydown", handleKeydown);
    }
  }

  function removeListeners() {
    if (typeof window === "undefined") return;
    window.removeEventListener("pointerdown", handlePointerDown, capturePointerDown);
    if (closeOnEscape) {
      window.removeEventListener("keydown", handleKeydown);
    }
  }

  watch(
    options.open,
    (isOpen) => {
      if (isOpen) {
        addListeners();
      } else {
        removeListeners();
      }
    },
    { immediate: true },
  );

  onBeforeUnmount(() => {
    removeListeners();
  });
}
