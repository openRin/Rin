import { describe, expect, test } from "bun:test";
import {
  computeNextReleaseVersion,
  evaluateReleaseWindow,
  isEligibleReleaseCommit,
  parseGitLogOutput,
  pickHighestStableTag,
} from "../lib/release-window.ts";

const MIN = 60;
const NOW = 1_800_000_000;

describe("release-window evaluator", () => {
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

  test("filters release bumps and docs/.github/markdown-only commits", () => {
    expect(
      isEligibleReleaseCommit({ subject: "chore(release): v1.2.1", files: ["src/a.ts"] }),
    ).toBe(false);
    expect(
      isEligibleReleaseCommit({
        subject: "chore: bump main to 1.2.2-dev",
        files: ["package.json"],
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
        subject: "fix: mixed change",
        files: ["README.md", "packages/ui/src/index.ts"],
      }),
    ).toBe(true);
  });

  test("enforces no-eligible-commits, 2h window-open, 10m settling, window-elapsed, force, and forceReleaseReason", () => {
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

    const open = evaluateReleaseWindow({
      lastStableTag: "v1.2.1",
      pkgVersion: "1.2.2-dev",
      commits: [
        {
          hash: "c1",
          timestampSec: NOW - 75 * MIN,
          subject: "fix: oauth redirect",
          files: ["packages/plugin-oauth-oidc/src/provider/generic-oauth.ts"],
        },
      ],
      nowSec: NOW,
    });
    expect(open.shouldRelease).toBe(false);
    expect(open.reason).toBe("window-open");
    expect(open.remainingMinutes).toBe(45);
    expect(open.nextVersion).toBe("1.2.2");

    const settling = evaluateReleaseWindow({
      lastStableTag: "v1.2.1",
      pkgVersion: "1.2.2-dev",
      commits: [
        {
          hash: "c1",
          timestampSec: NOW - 130 * MIN,
          subject: "fix: first",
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
    expect(settling.shouldRelease).toBe(false);
    expect(settling.reason).toBe("settling");
    expect(settling.remainingMinutes).toBe(6);

    const ready = evaluateReleaseWindow({
      lastStableTag: "v1.2.1",
      pkgVersion: "1.2.2-dev",
      commits: [
        {
          hash: "c1",
          timestampSec: NOW - 130 * MIN,
          subject: "fix: first",
          files: ["packages/core/a.ts"],
        },
        {
          hash: "c2",
          timestampSec: NOW - 15 * MIN,
          subject: "fix: second",
          files: ["packages/core/b.ts"],
        },
      ],
      nowSec: NOW,
    });
    expect(ready.shouldRelease).toBe(true);
    expect(ready.reason).toBe("window-elapsed");
    expect(ready.eligibleCount).toBe(2);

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
