import { describe, expect, test } from "bun:test";
import { computeBlockPatchPlan } from "../lib/preview-dom-patcher.ts";

describe("computeBlockPatchPlan", () => {
  test("returns empty middle range for identical block lists", () => {
    const blocks = ["<h1>Title</h1>", "<p>One</p>", "<p>Two</p>"];
    const plan = computeBlockPatchPlan(blocks, blocks);
    expect(plan.prefix).toBe(3);
    expect(plan.oldEnd).toBe(3);
    expect(plan.nextEnd).toBe(3);
    expect(plan.middleReused.size).toBe(0);
    expect(plan.unmatchedOldIndices).toEqual([]);
    expect(plan.unmatchedNextIndices).toEqual([]);
  });

  test("preserves prefix and suffix on a single middle paragraph edit", () => {
    const oldBlocks = [
      "<h1>Title</h1>",
      "<p>Intro</p>",
      "<p>Draft line</p>",
      '<pre data-language="ts"><code>const x = 1;</code></pre>',
      "<p>Outro</p>",
    ];
    const nextBlocks = [
      "<h1>Title</h1>",
      "<p>Intro</p>",
      "<p>Draft line updated</p>",
      '<pre data-language="ts"><code>const x = 1;</code></pre>',
      "<p>Outro</p>",
    ];

    const plan = computeBlockPatchPlan(oldBlocks, nextBlocks);
    expect(plan.prefix).toBe(2);
    expect(plan.oldEnd).toBe(3);
    expect(plan.nextEnd).toBe(3);
    expect(plan.unmatchedOldIndices).toEqual([2]);
    expect(plan.unmatchedNextIndices).toEqual([2]);
    expect(plan.middleReused.size).toBe(0);
  });

  test("handles middle insertion without disturbing surrounding blocks", () => {
    const oldBlocks = ["<h1>A</h1>", "<p>B</p>", "<p>D</p>"];
    const nextBlocks = ["<h1>A</h1>", "<p>B</p>", "<p>C</p>", "<p>D</p>"];

    const plan = computeBlockPatchPlan(oldBlocks, nextBlocks);
    expect(plan.prefix).toBe(2);
    expect(plan.oldEnd).toBe(2);
    expect(plan.nextEnd).toBe(3);
    expect(plan.unmatchedOldIndices).toEqual([]);
    expect(plan.unmatchedNextIndices).toEqual([2]);
  });

  test("handles middle deletion cleanly", () => {
    const oldBlocks = ["<h1>A</h1>", "<p>B</p>", "<p>C</p>", "<p>D</p>"];
    const nextBlocks = ["<h1>A</h1>", "<p>B</p>", "<p>D</p>"];

    const plan = computeBlockPatchPlan(oldBlocks, nextBlocks);
    expect(plan.prefix).toBe(2);
    expect(plan.oldEnd).toBe(3);
    expect(plan.nextEnd).toBe(2);
    expect(plan.unmatchedOldIndices).toEqual([2]);
    expect(plan.unmatchedNextIndices).toEqual([]);
  });

  test("reuses identical middle blocks when reordered or shifted around an edit", () => {
    const imgBlock = '<p><img src="/media/1.webp" alt="one"></p>';
    const codeBlock = '<pre data-language="mermaid"><code>graph TD; A-->B;</code></pre>';
    const oldBlocks = ["<h1>H</h1>", imgBlock, "<p>old</p>", codeBlock, "<p>end</p>"];
    const nextBlocks = ["<h1>H</h1>", "<p>new</p>", codeBlock, imgBlock, "<p>end</p>"];

    const plan = computeBlockPatchPlan(oldBlocks, nextBlocks);
    expect(plan.prefix).toBe(1);
    expect(plan.oldEnd).toBe(4);
    expect(plan.nextEnd).toBe(4);
    expect(plan.middleReused.get(2)).toBe(3);
    expect(plan.middleReused.get(3)).toBe(1);
    expect(plan.unmatchedOldIndices).toEqual([2]);
    expect(plan.unmatchedNextIndices).toEqual([1]);
  });

  test("handles empty to non-empty and non-empty to empty transitions", () => {
    const insertAll = computeBlockPatchPlan([], ["<p>A</p>", "<p>B</p>"]);
    expect(insertAll.prefix).toBe(0);
    expect(insertAll.oldEnd).toBe(0);
    expect(insertAll.nextEnd).toBe(2);
    expect(insertAll.unmatchedNextIndices).toEqual([0, 1]);

    const clearAll = computeBlockPatchPlan(["<p>A</p>", "<p>B</p>"], []);
    expect(clearAll.prefix).toBe(0);
    expect(clearAll.oldEnd).toBe(2);
    expect(clearAll.nextEnd).toBe(0);
    expect(clearAll.unmatchedOldIndices).toEqual([0, 1]);
  });

  test("does not double-match duplicate blocks in the middle pool", () => {
    const oldBlocks = ["<p>start</p>", "<hr>", "<p>a</p>", "<p>end</p>"];
    const nextBlocks = ["<p>start</p>", "<hr>", "<p>b</p>", "<hr>", "<p>end</p>"];

    const plan = computeBlockPatchPlan(oldBlocks, nextBlocks);
    expect(plan.prefix).toBe(2);
    expect(plan.oldEnd).toBe(3);
    expect(plan.nextEnd).toBe(4);
    expect(plan.middleReused.size).toBe(0);
    expect(plan.unmatchedOldIndices).toEqual([2]);
    expect(plan.unmatchedNextIndices).toEqual([2, 3]);
  });

  test("preserves unchanged embed placeholders across surrounding edits and isolates key edits", () => {
    const embedA =
      '<div class="rin-embed" data-rin-embed="download" data-rin-embed-key="kit"></div>';
    const embedB =
      '<div class="rin-embed" data-rin-embed="poll" data-rin-embed-key="vote-1"></div>';
    const embedBUpdated =
      '<div class="rin-embed" data-rin-embed="poll" data-rin-embed-key="vote-2"></div>';

    const editAround = computeBlockPatchPlan(
      ["<p>Intro</p>", embedA, "<p>Mid</p>", embedB],
      ["<p>Intro edited</p>", embedA, "<p>Mid</p>", embedB],
    );
    expect(editAround.prefix).toBe(0);
    expect(editAround.oldEnd).toBe(1);
    expect(editAround.nextEnd).toBe(1);
    expect(editAround.unmatchedOldIndices).toEqual([0]);
    expect(editAround.unmatchedNextIndices).toEqual([0]);

    const editKey = computeBlockPatchPlan(
      ["<p>Intro</p>", embedA, embedB],
      ["<p>Intro</p>", embedA, embedBUpdated],
    );
    expect(editKey.prefix).toBe(2);
    expect(editKey.unmatchedOldIndices).toEqual([2]);
    expect(editKey.unmatchedNextIndices).toEqual([2]);
  });

  test("preserves unchanged html live figures in place across surrounding edits", () => {
    const liveA =
      '<figure class="rin-live" data-rin-live="1" data-rin-live-code="PHA+QTwvcD4="><div class="rin-live-stage"></div></figure>';
    const liveB =
      '<figure class="rin-live" data-rin-live="1" data-rin-live-code="PHA+QjwvcD4="><div class="rin-live-stage"></div></figure>';
    const liveBUpdated =
      '<figure class="rin-live" data-rin-live="1" data-rin-live-code="PHA+QjI8L3A+"><div class="rin-live-stage"></div></figure>';

    const editAround = computeBlockPatchPlan(
      ["<p>Intro</p>", liveA, "<p>Mid</p>", liveB],
      ["<p>Intro edited</p>", liveA, "<p>Mid</p>", liveB],
    );
    expect(editAround.prefix).toBe(0);
    expect(editAround.oldEnd).toBe(1);
    expect(editAround.nextEnd).toBe(1);
    expect(editAround.unmatchedOldIndices).toEqual([0]);
    expect(editAround.unmatchedNextIndices).toEqual([0]);

    const editCode = computeBlockPatchPlan(
      ["<p>Intro</p>", liveA, liveB],
      ["<p>Intro</p>", liveA, liveBUpdated],
    );
    expect(editCode.prefix).toBe(2);
    expect(editCode.unmatchedOldIndices).toEqual([2]);
    expect(editCode.unmatchedNextIndices).toEqual([2]);
  });
});
