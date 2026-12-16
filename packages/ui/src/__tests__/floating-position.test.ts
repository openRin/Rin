import { describe, expect, test } from "bun:test";
import { computeFloatingPosition } from "../composables/useFloatingPosition.ts";

describe("computeFloatingPosition", () => {
  const baseTrigger = { top: 100, bottom: 132, left: 200, right: 300, width: 100 };

  test("positions below trigger with start, center, and end alignment", () => {
    expect(
      computeFloatingPosition({
        triggerRect: baseTrigger,
        contentWidth: 160,
        contentHeight: 120,
        viewportWidth: 1024,
        viewportHeight: 768,
        align: "start",
        sideOffset: 8,
      }),
    ).toEqual({ top: 140, left: 200, minWidth: 0 });

    expect(
      computeFloatingPosition({
        triggerRect: baseTrigger,
        contentWidth: 160,
        contentHeight: 120,
        viewportWidth: 1024,
        viewportHeight: 768,
        align: "center",
        sideOffset: 8,
      }),
    ).toEqual({ top: 140, left: 170, minWidth: 0 });

    expect(
      computeFloatingPosition({
        triggerRect: baseTrigger,
        contentWidth: 160,
        contentHeight: 120,
        viewportWidth: 1024,
        viewportHeight: 768,
        align: "end",
        sideOffset: 8,
      }),
    ).toEqual({ top: 140, left: 140, minWidth: 0 });
  });

  test("flips above trigger when insufficient space below", () => {
    const pos = computeFloatingPosition({
      triggerRect: { top: 680, bottom: 712, left: 200, right: 300, width: 100 },
      contentWidth: 160,
      contentHeight: 120,
      viewportWidth: 1024,
      viewportHeight: 768,
      align: "start",
      sideOffset: 8,
    });
    expect(pos.top).toBe(552);
  });

  test("clamps within viewport horizontally and respects matchTriggerWidth / minWidth", () => {
    const pos = computeFloatingPosition({
      triggerRect: { top: 40, bottom: 72, left: 950, right: 1010, width: 60 },
      contentWidth: 80,
      contentHeight: 100,
      viewportWidth: 1024,
      viewportHeight: 768,
      align: "start",
      sideOffset: 6,
      minWidth: 136,
      matchTriggerWidth: true,
    });
    expect(pos.minWidth).toBe(136);
    expect(pos.left).toBe(880);
  });
});
