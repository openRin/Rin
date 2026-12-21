import { describe, expect, test } from "bun:test";
import {
  computeNextReleaseVersion,
  evaluateReleaseWindow,
  isEligibleReleaseCommit,
  isShippablePackagePath,
  parseGitLogOutput,
  pickHighestStableTag,
} from "../lib/release-window.ts";

const MIN = 60;
const NOW = 1_800_000_000;

describe("release-window evaluator (Scheme A: 2h quiet debounce + 8h max-wait)", () => {
  test("pickHighestStableTag sorts by semver and ignores prereleases", () => {
    expect(
      pickHighestStableTag([
        "v1.2.0",
        "v1.10.0",
        "v1.2.1-nightly.20261220",
        "v1.2.1-rc.1",
        "v1.2.1",
        "sdk-v1.99.0",
      ]),
    ).toBe("v1.10.0");
    expect(pickHighestStableTag(["v1.0.0-alpha.1"])).toBeNull();
  });

  test("computeNextReleaseVersion takes highest of patch+1, pkg base, and minVersion", () => {
    expect(computeNextReleaseVersion({ lastStableTag: "v1.2.1", pkgVersion: "1.2.2-dev" })).toBe(
      "1.2.2",
    );
    expect(computeNextReleaseVersion({ lastStableTag: "v1.2.1", pkgVersion: "1.3.0-dev" })).toBe(
      "1.3.0",
    );
    expect(
      computeNextReleaseVersion({
        lastStableTag: "v1.2.1",
        pkgVersion: "1.2.2-dev",
        minVersion: "1.2.5",
      }),
    ).toBe("1.2.5");
  });

  test("uses strict shippable path allowlist and ignores all release/tooling/test-only commits", () => {
    expect(
      isEligibleReleaseCommit({
        subject: "chore(release): v1.2.1",
        files: ["packages/a/src/a.ts"],
      }),
    ).toBe(false);
    expect(
      isEligibleReleaseCommit({
        subject: "chore: bump main to 1.2.2-dev",
        files: ["packages/a/package.json"],
      }),
    ).toBe(false);
    expect(
      isEligibleReleaseCommit({
        subject: "feat(release): add 2h batching auto-release train (#746)",
        files: [
          ".github/workflows/auto-release.yml",
          "scripts/lib/release-window.ts",
          "scripts/__tests__/release-window.test.ts",
          "AGENTS.md",
        ],
      }),
    ).toBe(false);
    expect(
      isEligibleReleaseCommit({
        subject: "fix(release): tweak version script",
        files: ["packages/cli/package.json"],
      }),
    ).toBe(false);
    expect(
      isEligibleReleaseCommit({
        subject: "docs: update guide",
        files: ["docs/zh_CN/guide.md", ".github/workflows/ci.yml", "README.md", "LICENSE"],
      }),
    ).toBe(false);
    expect(
      isEligibleReleaseCommit({
        subject: "chore: tooling and tests only",
        files: [
          "scripts/foo.ts",
          "tests/e2e/bar.test.ts",
          "packages/ui/src/__tests__/foo.test.ts",
          "packages/ui/README.md",
          "biome.json",
        ],
      }),
    ).toBe(false);
    expect(isEligibleReleaseCommit({ subject: "fix: empty commit", files: [] })).toBe(false);
    expect(
      isEligibleReleaseCommit({
        subject: "fix: mixed change",
        files: ["README.md", "packages/ui/src/index.ts"],
      }),
    ).toBe(true);
    expect(isShippablePackagePath("plugins/media/src/server/fast-reader.ts")).toBe(true);
    expect(isShippablePackagePath("migrations/0015_add_idx.sql")).toBe(true);
    expect(isShippablePackagePath("worker-hooks.ts")).toBe(true);
    expect(isShippablePackagePath("rin.config.ts")).toBe(true);
    expect(isShippablePackagePath("scripts/lib/release-window.ts")).toBe(false);
  });

  test("enforces debounce reset, quiet-elapsed, max-wait-settling, max-wait-reached, force, and sdk-released", () => {
    const empty = evaluateReleaseWindow({
      lastStableTag: "v1.2.1",
      pkgVersion: "1.2.2-dev",
      commits: [
        {
          hash: "a",
          timestampSec: NOW - 200 * MIN,
          subject: "chore(release): bump main to 1.2.2-dev",
          files: ["package.json"],
        },
        {
          hash: "b",
          timestampSec: NOW - 180 * MIN,
          subject: "docs: tweak readme",
          files: ["README.md"],
        },
      ],
      nowSec: NOW,
    });
    expect(empty.shouldRelease).toBe(false);
    expect(empty.reason).toBe("no-eligible-commits");
    expect(empty.eligibleCount).toBe(0);

    // First commit is 3h old, but latest commit is 50m old -> debounce resets and waits 70m more
    const debounced = evaluateReleaseWindow({
      lastStableTag: "v1.2.1",
      pkgVersion: "1.2.2-dev",
      commits: [
        {
          hash: "c1",
          timestampSec: NOW - 180 * MIN,
          subject: "fix: first",
          files: ["packages/core/a.ts"],
        },
        {
          hash: "c2",
          timestampSec: NOW - 50 * MIN,
          subject: "fix: follow-up bug",
          files: ["packages/core/b.ts"],
        },
      ],
      nowSec: NOW,
    });
    expect(debounced.shouldRelease).toBe(false);
    expect(debounced.reason).toBe("waiting-quiet");
    expect(debounced.remainingMinutes).toBe(70);
    expect(debounced.eligibleCount).toBe(2);

    // Quiet period exceeded -> ships immediately even before 8h max-wait
    const quietElapsed = evaluateReleaseWindow({
      lastStableTag: "v1.2.1",
      pkgVersion: "1.2.2-dev",
      commits: [
        {
          hash: "c1",
          timestampSec: NOW - 150 * MIN,
          subject: "fix: first",
          files: ["packages/core/a.ts"],
        },
        {
          hash: "c2",
          timestampSec: NOW - 125 * MIN,
          subject: "fix: second",
          files: ["packages/core/b.ts"],
        },
      ],
      nowSec: NOW,
    });
    expect(quietElapsed.shouldRelease).toBe(true);
    expect(quietElapsed.reason).toBe("quiet-elapsed");
    expect(quietElapsed.nextVersion).toBe("1.2.2");

    // 8h hard cap reached, but latest commit landed 4m ago -> waits 6m settle buffer
    const maxWaitSettling = evaluateReleaseWindow({
      lastStableTag: "v1.2.1",
      pkgVersion: "1.2.2-dev",
      commits: [
        {
          hash: "c1",
          timestampSec: NOW - 490 * MIN,
          subject: "fix: wave start",
          files: ["packages/core/a.ts"],
        },
        {
          hash: "c2",
          timestampSec: NOW - 4 * MIN,
          subject: "fix: just landed",
          files: ["packages/core/b.ts"],
        },
      ],
      nowSec: NOW,
    });
    expect(maxWaitSettling.shouldRelease).toBe(false);
    expect(maxWaitSettling.reason).toBe("max-wait-settling");
    expect(maxWaitSettling.remainingMinutes).toBe(6);

    // 8h hard cap reached and latest commit >= 10m ago -> ships despite <2h quiet period
    const maxWaitReached = evaluateReleaseWindow({
      lastStableTag: "v1.2.1",
      pkgVersion: "1.2.2-dev",
      commits: [
        {
          hash: "c1",
          timestampSec: NOW - 490 * MIN,
          subject: "fix: wave start",
          files: ["packages/core/a.ts"],
        },
        {
          hash: "c2",
          timestampSec: NOW - 20 * MIN,
          subject: "fix: wave tail",
          files: ["packages/core/b.ts"],
        },
      ],
      nowSec: NOW,
    });
    expect(maxWaitReached.shouldRelease).toBe(true);
    expect(maxWaitReached.reason).toBe("max-wait-reached");
    expect(maxWaitReached.eligibleCount).toBe(2);

    // Remaining time clamps to max-wait if max-wait is closer than quiet period
    const nearCap = evaluateReleaseWindow({
      lastStableTag: "v1.2.1",
      pkgVersion: "1.2.2-dev",
      commits: [
        {
          hash: "c1",
          timestampSec: NOW - 455 * MIN,
          subject: "fix: wave start",
          files: ["packages/core/a.ts"],
        },
        {
          hash: "c2",
          timestampSec: NOW - 15 * MIN,
          subject: "fix: wave mid",
          files: ["packages/core/b.ts"],
        },
      ],
      nowSec: NOW,
    });
    expect(nearCap.shouldRelease).toBe(false);
    expect(nearCap.reason).toBe("waiting-quiet");
    expect(nearCap.remainingMinutes).toBe(25);

    const forced = evaluateReleaseWindow({
      lastStableTag: "v1.2.1",
      pkgVersion: "1.2.2-dev",
      commits: [
        {
          hash: "c1",
          timestampSec: NOW - 2 * MIN,
          subject: "fix: urgent",
          files: ["packages/core/a.ts"],
        },
      ],
      nowSec: NOW,
      force: true,
    });
    expect(forced.shouldRelease).toBe(true);
    expect(forced.reason).toBe("forced");

    const sdkReason = evaluateReleaseWindow({
      lastStableTag: "v1.2.1",
      pkgVersion: "1.2.2-dev",
      commits: [],
      nowSec: NOW,
      minVersion: "1.2.2",
      forceReleaseReason: "sdk-released",
    });
    expect(sdkReason.shouldRelease).toBe(true);
    expect(sdkReason.reason).toBe("sdk-released");
    expect(sdkReason.nextVersion).toBe("1.2.2");
  });

  test("parseGitLogOutput parses multiple commits and file lists", () => {
    const raw = [
      "===COMMIT===",
      "abc123",
      "1700000000",
      "fix: one",
      "packages/a.ts",
      "===COMMIT===",
      "def456",
      "1700003600",
      "feat: two",
      "packages/b.ts",
      "README.md",
    ].join("\n");
    expect(parseGitLogOutput(raw)).toEqual([
      { hash: "abc123", timestampSec: 1700000000, subject: "fix: one", files: ["packages/a.ts"] },
      {
        hash: "def456",
        timestampSec: 1700003600,
        subject: "feat: two",
        files: ["packages/b.ts", "README.md"],
      },
    ]);
  });
});
