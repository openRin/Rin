import { describe, expect, test } from "bun:test";
import { computeDialogZIndex } from "../composables/useDialogStack.ts";

describe("computeDialogZIndex", () => {
  test("stacks overlays strictly above previous dialog content for normal dialogs", () => {
    const first = computeDialogZIndex(0, false);
    const second = computeDialogZIndex(1, false);
    const third = computeDialogZIndex(2, false);

    expect(first).toEqual({ overlay: 80, content: 81 });
    expect(second).toEqual({ overlay: 82, content: 83 });
    expect(third).toEqual({ overlay: 84, content: 85 });

    expect(second.overlay).toBeGreaterThan(first.content);
    expect(third.overlay).toBeGreaterThan(second.content);
  });

  test("preserves topLayer priority above normal stacked dialogs", () => {
    const stackedNormal = computeDialogZIndex(2, false);
    const topFirst = computeDialogZIndex(0, true);
    const topSecond = computeDialogZIndex(1, true);

    expect(topFirst).toEqual({ overlay: 120, content: 121 });
    expect(topSecond).toEqual({ overlay: 122, content: 123 });
    expect(topFirst.overlay).toBeGreaterThan(stackedNormal.content);
    expect(topSecond.overlay).toBeGreaterThan(topFirst.content);
  });
});
