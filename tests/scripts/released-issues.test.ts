import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  computeLabelMutations,
  extractClosedIssueNumbers,
  isStableReleaseTag,
  resolveReleaseCommitRange,
} from "../../scripts/lib/released-issues.ts";

const ROOT = resolve(import.meta.dir, "../..");

describe("released-issues", () => {
  test("isStableReleaseTag accepts only strict stable vX.Y.Z tags", () => {
    expect(isStableReleaseTag("v1.0.0")).toBe(true);
    expect(isStableReleaseTag("v1.2.3")).toBe(true);
    expect(isStableReleaseTag(" v2.10.4 ")).toBe(true);

    expect(isStableReleaseTag("v1.2.0-nightly.20261220")).toBe(false);
    expect(isStableReleaseTag("v1.1.0-alpha.1")).toBe(false);
    expect(isStableReleaseTag("v1.1.0-rc.1")).toBe(false);
    expect(isStableReleaseTag("v1.2.4-dev")).toBe(false);
    expect(isStableReleaseTag("sdk-v1.0.1")).toBe(false);
    expect(isStableReleaseTag("1.2.3")).toBe(false);
  });

  test("extractClosedIssueNumbers matches strict closing keywords only", () => {
    const messages = [
      "fix(moments): align markdown (Fixes #742)",
      "chore(api): clean handler\n\nFixes: #743\nCloses #12\nResolves #34",
      "fix(ui): patch spacing\n\nFixed #56, Fix #78, Closed #90, Resolved #91, fixes #12",
      "feat(ui): add dropdown (#741)",
      "docs: note progress\n\nRefs #100\nSee #101\nRelated to (#102)",
      "fix(sdk): sync helper\n\nFixes openRin/sdk#82",
      'Revert "fix(moments): align markdown (Fixes #742)"\n\nThis reverts commit abcdef. Fixes #744.',
      "chore: ignore zero and prefixed words\n\nFixes #0\nmy_fixes #99",
    ];
    expect(extractClosedIssueNumbers(messages)).toEqual([12, 34, 56, 78, 90, 91, 742, 743]);
  });

  test("resolveReleaseCommitRange picks previous stable tag and skips prereleases", () => {
    const tags = [
      "v1.0.1",
      "v1.0.2-nightly.20261219",
      "v1.1.0-alpha.1",
      "v1.1.0-rc.1",
      "v1.2.0",
      "v1.2.1",
    ];
    expect(resolveReleaseCommitRange(tags, "v1.2.0")).toEqual({
      prevTag: "v1.0.1",
      gitLogArgs: ["log", "v1.0.1..HEAD", "--format=%B%x1e"],
    });
    expect(resolveReleaseCommitRange(tags, "v1.2.1")).toEqual({
      prevTag: "v1.2.0",
      gitLogArgs: ["log", "v1.2.0..HEAD", "--format=%B%x1e"],
    });
    expect(resolveReleaseCommitRange(["v1.0.0-nightly.20261201"], "v1.0.0")).toEqual({
      prevTag: null,
      gitLogArgs: ["log", "-n", "50", "HEAD", "--format=%B%x1e"],
    });
  });

  test("computeLabelMutations is idempotent and removes stale labels", () => {
    expect(computeLabelMutations(["bug", "fixed-in-main"])).toEqual({
      addReleased: true,
      removeStale: ["fixed-in-main"],
    });
    expect(computeLabelMutations(["released"])).toEqual({
      addReleased: false,
      removeStale: [],
    });
    expect(computeLabelMutations(["released", "fixed-in-release"])).toEqual({
      addReleased: false,
      removeStale: ["fixed-in-release"],
    });
  });

  test("workflow and script never post comments or close issues", () => {
    const workflow = readFileSync(
      resolve(ROOT, ".github/workflows/notify-released-issues.yml"),
      "utf8",
    );
    const script = readFileSync(resolve(ROOT, "scripts/lib/released-issues.ts"), "utf8");

    expect(workflow).toContain("bun scripts/lib/released-issues.ts");
    for (const content of [workflow, script]) {
      expect(content).not.toContain("/comments");
      expect(content).not.toContain("createComment");
      expect(content).not.toContain("state_reason");
      expect(content).not.toContain('state: "closed"');
    }
  });
});
