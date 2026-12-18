import { describe, expect, test } from "bun:test";
import { diffLines, MAX_DIFF_LINES, MAX_DP_CELLS } from "../admin/diff-lines.ts";

describe("revisions diffLines helper", () => {
  test("handles empty and identical inputs", () => {
    expect(diffLines("", "")).toEqual({ lines: [], added: 0, removed: 0, truncated: false });

    const same = diffLines("alpha\nbeta", "alpha\nbeta");
    expect(same.added).toBe(0);
    expect(same.removed).toBe(0);
    expect(same.truncated).toBe(false);
    expect(same.lines).toEqual([
      { kind: "unchanged", text: "alpha" },
      { kind: "unchanged", text: "beta" },
    ]);
  });

  test("handles pure additions, pure deletions, and CRLF normalization", () => {
    const addedOnly = diffLines("", "one\r\ntwo");
    expect(addedOnly).toEqual({
      lines: [
        { kind: "added", text: "one" },
        { kind: "added", text: "two" },
      ],
      added: 2,
      removed: 0,
      truncated: false,
    });

    const removedOnly = diffLines("one\r\ntwo", "");
    expect(removedOnly).toEqual({
      lines: [
        { kind: "removed", text: "one" },
        { kind: "removed", text: "two" },
      ],
      added: 0,
      removed: 2,
      truncated: false,
    });
  });

  test("computes minimal LCS diff preserving common prefix and suffix", () => {
    const res = diffLines(
      "# Heading\nintro\nold line\nfooter",
      "# Heading\nintro\nnew line\nextra line\nfooter",
    );
    expect(res.truncated).toBe(false);
    expect(res.removed).toBe(1);
    expect(res.added).toBe(2);
    expect(res.lines).toEqual([
      { kind: "unchanged", text: "# Heading" },
      { kind: "unchanged", text: "intro" },
      { kind: "removed", text: "old line" },
      { kind: "added", text: "new line" },
      { kind: "added", text: "extra line" },
      { kind: "unchanged", text: "footer" },
    ]);
  });

  test("falls back safely with truncated flag on huge documents (>4000 lines)", () => {
    const before = Array.from({ length: 2200 }, (_, i) => `old-${i}`).join("\n");
    const after = Array.from({ length: 2200 }, (_, i) => `new-${i}`).join("\n");
    const res = diffLines(before, after);
    expect(res.truncated).toBe(true);
    expect(res.removed).toBe(2200);
    expect(res.added).toBe(2200);
    expect(res.lines.length).toBe(4400);
  });

  test("caps Uint16Array DP peak memory strictly under 1.1 MiB and triggers cell-budget fallback", () => {
    const peakDpBytes = (MAX_DP_CELLS + MAX_DIFF_LINES + 1) * Uint16Array.BYTES_PER_ELEMENT;
    expect(peakDpBytes).toBeLessThan(1.1 * 1024 * 1024);

    // 750 * 750 = 562,500 > MAX_DP_CELLS (500,000), while 750 + 750 = 1500 <= MAX_DIFF_LINES
    const before = Array.from({ length: 750 }, (_, i) => `left-${i}`).join("\n");
    const after = Array.from({ length: 750 }, (_, i) => `right-${i}`).join("\n");
    const res = diffLines(before, after);
    expect(res.truncated).toBe(true);
    expect(res.removed).toBe(750);
    expect(res.added).toBe(750);
  });

  test("handles pure middle insertions and deletions without DP truncation", () => {
    const inserted = Array.from({ length: 2500 }, (_, i) => `ins-${i}`);
    const before = ["head", "tail"].join("\n");
    const after = ["head", ...inserted, "tail"].join("\n");

    const addRes = diffLines(before, after);
    expect(addRes.truncated).toBe(false);
    expect(addRes.added).toBe(2500);
    expect(addRes.removed).toBe(0);
    expect(addRes.lines[0]).toEqual({ kind: "unchanged", text: "head" });
    expect(addRes.lines[addRes.lines.length - 1]).toEqual({ kind: "unchanged", text: "tail" });

    const delRes = diffLines(after, before);
    expect(delRes.truncated).toBe(false);
    expect(delRes.removed).toBe(2500);
    expect(delRes.added).toBe(0);
  });
});
