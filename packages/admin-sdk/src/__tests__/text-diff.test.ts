import { describe, expect, test } from "bun:test";
import { computeTextDiff } from "../lib/text-diff.ts";

describe("computeTextDiff", () => {
  test("highlights only changed English words while keeping common spans equal", () => {
    const oldText =
      "A blog built on the full Cloudflare suite. No server or ICP filing is required; all you need is a domain pointed to Cloudflare.";
    const newText =
      "A blog based on the full Cloudflare suite. No server and no filing required; all you need is a domain resolved to Cloudflare.";

    const diff = computeTextDiff(oldText, newText);
    expect(diff.oldSegments.filter((s) => s.type === "removed").map((s) => s.text)).toEqual([
      "built",
      "or",
      "ICP",
      "is ",
      "pointed",
    ]);
    expect(diff.newSegments.filter((s) => s.type === "added").map((s) => s.text)).toEqual([
      "based",
      "and",
      "no",
      "resolved",
    ]);
    expect(diff.oldSegments.map((s) => s.text).join("")).toBe(oldText);
    expect(diff.newSegments.map((s) => s.text).join("")).toBe(newText);
  });

  test("diffs CJK characters cleanly", () => {
    const diff = computeTextDiff("基于 Cloudflare 构建的博客", "使用 Cloudflare 驱动的博客");
    expect(diff.oldSegments.filter((s) => s.type === "removed").map((s) => s.text)).toEqual([
      "基于",
      "构建",
    ]);
    expect(diff.newSegments.filter((s) => s.type === "added").map((s) => s.text)).toEqual([
      "使用",
      "驱动",
    ]);
  });

  test("handles empty, identical, and oversized strings safely", () => {
    expect(computeTextDiff("same", "same")).toEqual({
      oldSegments: [{ type: "equal", text: "same" }],
      newSegments: [{ type: "equal", text: "same" }],
    });
    expect(computeTextDiff("", "added")).toEqual({
      oldSegments: [],
      newSegments: [{ type: "added", text: "added" }],
    });
    expect(computeTextDiff("gone", "")).toEqual({
      oldSegments: [{ type: "removed", text: "gone" }],
      newSegments: [],
    });

    const longOld = `prefix ${"word ".repeat(300)}suffix`;
    const longNew = `prefix ${"item ".repeat(300)}suffix`;
    const bigDiff = computeTextDiff(longOld, longNew);
    expect(bigDiff.oldSegments[0]).toEqual({ type: "equal", text: "prefix " });
    expect(bigDiff.oldSegments[bigDiff.oldSegments.length - 1]).toEqual({
      type: "equal",
      text: " suffix",
    });
    expect(bigDiff.oldSegments.map((s) => s.text).join("")).toBe(longOld);
    expect(bigDiff.newSegments.map((s) => s.text).join("")).toBe(longNew);
  });
});
