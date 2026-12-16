import { describe, expect, test } from "bun:test";
import { normalizeRadiusRatio, traceRoundedRectPath } from "../utils/canvas-crop.ts";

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
});
