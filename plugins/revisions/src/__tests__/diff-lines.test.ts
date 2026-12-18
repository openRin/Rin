import { describe, expect, test } from "bun:test";
import { diffLines } from "../admin/diff-lines.ts";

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
});
