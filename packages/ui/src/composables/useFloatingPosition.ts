import { type ComputedRef, nextTick, onBeforeUnmount, type Ref, ref, watch } from "vue";

export interface FloatingRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
}

export interface ComputeFloatingPositionInput {
  triggerRect: FloatingRect;
  contentWidth: number;
  contentHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  align?: "start" | "center" | "end";
  sideOffset?: number;
  padding?: number;
  minWidth?: number;
  matchTriggerWidth?: boolean;
}

export interface ComputedFloatingPosition {
  top: number;
  left: number;
  minWidth: number;
}

export function computeFloatingPosition(
  input: ComputeFloatingPositionInput,
): ComputedFloatingPosition {
  const align = input.align ?? "start";
  const sideOffset = input.sideOffset ?? 6;
  const pad = input.padding ?? 8;
  const minWidth = Math.max(
    input.matchTriggerWidth ? input.triggerRect.width : 0,
    input.minWidth ?? 0,
  );
  const effectiveWidth = Math.max(input.contentWidth, minWidth);

  let left = input.triggerRect.left;
  if (align === "center") {
    left = input.triggerRect.left + (input.triggerRect.width - effectiveWidth) / 2;
  } else if (align === "end") {
    left = input.triggerRect.right - effectiveWidth;
  }
  left = Math.max(pad, Math.min(left, Math.max(pad, input.viewportWidth - effectiveWidth - pad)));

  let top = input.triggerRect.bottom + sideOffset;
  if (
    top + input.contentHeight > input.viewportHeight - pad &&
    input.triggerRect.top - sideOffset - input.contentHeight >= pad
  ) {
    top = input.triggerRect.top - sideOffset - input.contentHeight;
  }
  top = Math.max(
    pad,
    Math.min(top, Math.max(pad, input.viewportHeight - input.contentHeight - pad)),
  );

  return {
    top: Math.round(top),
    left: Math.round(left),
    minWidth: Math.round(minWidth),
  };
}

export interface UseFloatingPositionOptions {
  open: Ref<boolean> | ComputedRef<boolean>;
  triggerRef: Ref<HTMLElement | null>;
  contentRef: Ref<HTMLElement | null>;
  align?: Ref<"start" | "center" | "end"> | "start" | "center" | "end";
  sideOffset?: Ref<number> | number;
  padding?: number;
  minWidth?: number;
  matchTriggerWidth?: boolean;
  estimatedHeight?: () => number;
}

export function useFloatingPosition(options: UseFloatingPositionOptions) {
  const coords = ref<ComputedFloatingPosition>({
    top: 0,
    left: 0,
    minWidth: options.minWidth ?? 0,
  });

  function updatePosition() {
    if (typeof window === "undefined") return;
    const trigger = options.triggerRef.value;
    if (!trigger || !trigger.isConnected) return;

    const content = options.contentRef.value;
    const rect = trigger.getBoundingClientRect();
    const contentWidth = content?.offsetWidth ?? 0;
    const measuredHeight = content?.offsetHeight ?? 0;
    const contentHeight = measuredHeight > 0 ? measuredHeight : (options.estimatedHeight?.() ?? 0);

    const align =
      typeof options.align === "object" ? options.align.value : (options.align ?? "start");
    const sideOffset =
      typeof options.sideOffset === "object" ? options.sideOffset.value : (options.sideOffset ?? 6);

    coords.value = computeFloatingPosition({
      triggerRect: {
        top: rect.top,
        bottom: rect.bottom,
        left: rect.left,
        right: rect.right,
        width: rect.width,
      },
      contentWidth,
      contentHeight,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      align,
      sideOffset,
      padding: options.padding,
      minWidth: options.minWidth,
      matchTriggerWidth: options.matchTriggerWidth,
    });
  }

  function addListeners() {
    if (typeof window === "undefined") return;
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
  }

  function removeListeners() {
    if (typeof window === "undefined") return;
    window.removeEventListener("resize", updatePosition);
    window.removeEventListener("scroll", updatePosition, true);
  }

  watch(
    options.open,
    async (isOpen) => {
      if (isOpen) {
        await nextTick();
        updatePosition();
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

  return { coords, updatePosition };
}
