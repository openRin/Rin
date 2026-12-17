export interface DialogZIndex {
  overlay: number;
  content: number;
}

/** Compute overlay/content z-index pair so stacked dialogs always dim lower ones. */
export function computeDialogZIndex(stackIndex: number, topLayer = false): DialogZIndex {
  const safeIndex = Math.max(0, stackIndex);
  const base = topLayer ? 120 : 80;
  return {
    overlay: base + safeIndex * 2,
    content: base + safeIndex * 2 + 1,
  };
}
