import { describe, expect, test } from "bun:test";
import {
  buildMonotonicAnchors,
  estimateVisualLineOffsets,
  extractMarkdownAnchors,
  interpolateScroll,
} from "../lib/editor-scroll-sync.ts";

describe("extractMarkdownAnchors", () => {
  test("extracts headings, code fences, and standalone images while ignoring fenced interiors", () => {
    const md = [
      "# Heading One",
      "",
      "Some paragraph text.",
      "",
      "![Cover](https://example.com/a.webp)",
      "",
      "```markdown",
      "# Not a heading",
      "![Not an image](https://example.com/ignored.png)",
      "```",
      "",
      "## Heading Two",
      "",
      "Inline ![badge](https://example.com/b.png) inside text.",
      "",
      "~~~ts",
      "const a = 1;",
      "~~~",
      "",
      "### Heading Three",
    ].join("\n");

    expect(extractMarkdownAnchors(md)).toEqual([
      { kind: "heading", level: 1, line: 0 },
      { kind: "image", line: 4 },
      { kind: "code", line: 6 },
      { kind: "heading", level: 2, line: 11 },
      { kind: "code", line: 15 },
      { kind: "heading", level: 3, line: 19 },
    ]);
  });

  test("returns empty array for empty content", () => {
    expect(extractMarkdownAnchors("")).toEqual([]);
  });

  test("extracts standalone embed shortcodes outside fenced code blocks", () => {
    const md = [
      "# Title",
      "",
      "[[download:rin-kit]]",
      "",
      "```md",
      "[[poll:ignored-in-fence]]",
      "```",
      "",
      "Inline [[poll:ignored-inline]] text",
      "",
      "[[poll:fav-theme]]",
    ].join("\n");

    expect(extractMarkdownAnchors(md)).toEqual([
      { kind: "heading", level: 1, line: 0 },
      { kind: "embed", line: 2 },
      { kind: "code", line: 4 },
      { kind: "embed", line: 10 },
    ]);
  });
});

describe("estimateVisualLineOffsets", () => {
  test("accounts for wrapped ASCII and double-width CJK lines", () => {
    const md = [
      "short",
      "",
      "这是一个非常长的中文段落用于测试编辑器的自动换行估算逻辑",
      "a".repeat(50),
    ].join("\n");

    const result = estimateVisualLineOffsets(md, 20);
    expect(result.lineOffsets[0]).toBe(0);
    expect(result.lineOffsets[1]).toBe(1);
    expect(result.lineOffsets[2]).toBe(2);
    // 26 CJK chars * 2 units = 52 units / 20 = 3 visual lines
    expect(result.lineOffsets[3]).toBe(5);
    // 50 ASCII chars / 20 = 3 visual lines
    expect(result.totalLines).toBe(8);
  });
});

describe("buildMonotonicAnchors", () => {
  test("clamps pairs, drops non-monotonic inversions, and pins both endpoints", () => {
    const anchors = buildMonotonicAnchors(
      [
        { editorY: 120, previewY: 300 },
        { editorY: 200, previewY: 250 }, // inversion: ignored
        { editorY: 150, previewY: 300 }, // duplicate previewY: ignored
        { editorY: 500, previewY: 1200 },
        { editorY: 9999, previewY: 9999 }, // clamped to max
      ],
      800,
      2000,
    );

    expect(anchors).toEqual([
      { editorY: 0, previewY: 0 },
      { editorY: 120, previewY: 300 },
      { editorY: 500, previewY: 1200 },
      { editorY: 800, previewY: 2000 },
    ]);
  });

  test("handles zero scroll range without producing duplicates", () => {
    expect(buildMonotonicAnchors([{ editorY: 10, previewY: 20 }], 0, 0)).toEqual([
      { editorY: 0, previewY: 0 },
    ]);
  });
});

describe("interpolateScroll", () => {
  const anchors = [
    { editorY: 0, previewY: 0 },
    { editorY: 100, previewY: 500 }, // tall image above heading 1
    { editorY: 400, previewY: 800 }, // long markdown / compact preview
    { editorY: 800, previewY: 2000 },
  ];

  test("maps editor -> preview accurately across non-uniform heights", () => {
    expect(interpolateScroll(0, anchors, "editor-to-preview")).toBe(0);
    expect(interpolateScroll(50, anchors, "editor-to-preview")).toBe(250);
    expect(interpolateScroll(100, anchors, "editor-to-preview")).toBe(500);
    expect(interpolateScroll(250, anchors, "editor-to-preview")).toBe(650);
    expect(interpolateScroll(800, anchors, "editor-to-preview")).toBe(2000);
    expect(interpolateScroll(950, anchors, "editor-to-preview")).toBe(2000);
  });

  test("maps preview -> editor symmetrically without NaN", () => {
    expect(interpolateScroll(0, anchors, "preview-to-editor")).toBe(0);
    expect(interpolateScroll(250, anchors, "preview-to-editor")).toBe(50);
    expect(interpolateScroll(500, anchors, "preview-to-editor")).toBe(100);
    expect(interpolateScroll(650, anchors, "preview-to-editor")).toBe(250);
    expect(interpolateScroll(1400, anchors, "preview-to-editor")).toBe(600);
    expect(interpolateScroll(2000, anchors, "preview-to-editor")).toBe(800);
  });

  test("returns 0 safely for empty or single-anchor ranges", () => {
    expect(interpolateScroll(50, [], "editor-to-preview")).toBe(0);
    expect(interpolateScroll(50, [{ editorY: 0, previewY: 0 }], "editor-to-preview")).toBe(0);
    expect(interpolateScroll(Number.NaN, anchors, "preview-to-editor")).toBe(0);
  });
});
