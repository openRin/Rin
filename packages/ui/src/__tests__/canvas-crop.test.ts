import { describe, expect, test } from "bun:test";
import {
  clampCropOffsets,
  getCropBaseScale,
  normalizeRadiusRatio,
  traceRoundedRectPath,
} from "../utils/canvas-crop.ts";

describe("canvas-crop helpers", () => {
  test("normalizeRadiusRatio clamps invalid, negative, and oversized ratios", () => {
    expect(normalizeRadiusRatio(undefined)).toBe(0);
    expect(normalizeRadiusRatio(-0.2)).toBe(0);
    expect(normalizeRadiusRatio(Number.NaN)).toBe(0);
    expect(normalizeRadiusRatio(0.22)).toBe(0.22);
    expect(normalizeRadiusRatio(0.8)).toBe(0.5);
  });

  test("traceRoundedRectPath clamps radius to half the shortest edge and emits closed path", () => {
    const ops: Array<{ op: string; args: number[] }> = [];
    const mockCtx = {
      moveTo: (x: number, y: number) => ops.push({ op: "moveTo", args: [x, y] }),
      arcTo: (x1: number, y1: number, x2: number, y2: number, r: number) =>
        ops.push({ op: "arcTo", args: [x1, y1, x2, y2, r] }),
      closePath: () => ops.push({ op: "closePath", args: [] }),
    };

    traceRoundedRectPath(mockCtx, 4, 4, 100, 80, 16);
    expect(ops[0]).toEqual({ op: "moveTo", args: [20, 4] });
    expect(ops[1]).toEqual({ op: "arcTo", args: [104, 4, 104, 84, 16] });
    expect(ops[4]).toEqual({ op: "arcTo", args: [4, 4, 104, 4, 16] });
    expect(ops[5]).toEqual({ op: "closePath", args: [] });

    ops.length = 0;
    traceRoundedRectPath(mockCtx, 0, 0, 100, 60, 999);
    expect(ops[0]).toEqual({ op: "moveTo", args: [30, 0] });
    expect(ops[1]).toEqual({ op: "arcTo", args: [100, 0, 100, 60, 30] });

    ops.length = 0;
    traceRoundedRectPath(mockCtx, 0, 0, 100, 100, 0);
    expect(ops[0]).toEqual({ op: "moveTo", args: [0, 0] });
    expect(ops[1]).toEqual({ op: "arcTo", args: [100, 0, 100, 100, 0] });
  });

  test("getCropBaseScale and clampCropOffsets keep image covering the stage", () => {
    // 1000x500 landscape image inside 280x280 square stage -> scale = 280/500 = 0.56
    expect(getCropBaseScale(1000, 500, 280, 280)).toBeCloseTo(0.56, 4);
    expect(clampCropOffsets(1000, 500, 280, 280, 1, 999, 999)).toEqual({ x: 140, y: 0 });
    expect(clampCropOffsets(1000, 500, 280, 280, 1, -999, -999)).toEqual({ x: -140, y: 0 });

    // 600x900 portrait image inside 320x180 wide stage -> scale = 320/600
    const scale = getCropBaseScale(600, 900, 320, 180);
    expect(scale).toBeCloseTo(320 / 600, 4);
    expect(clampCropOffsets(600, 900, 320, 180, 1, 50, -500)).toEqual({ x: 0, y: -150 });
    // At zoom 2, horizontal pan is unlocked
    const zoomed = clampCropOffsets(600, 900, 320, 180, 2, 500, 0);
    expect(zoomed.x).toBe(160);
    expect(zoomed.y).toBe(0);
  });
});
