import { describe, expect, test } from "bun:test";
import {
  compareSemver,
  computeDistTagUpdates,
  parseNpmViewDistTagsOutput,
} from "../lib/dist-tags.ts";

describe("compareSemver", () => {
  test("compares major, minor, patch, and prerelease ordering per SemVer 2.0.0", () => {
    expect(compareSemver("1.1.0-alpha.1", "1.1.0-rc.1")).toBeLessThan(0);
    expect(compareSemver("1.1.0-rc.1", "1.1.0-rc.2")).toBeLessThan(0);
    expect(compareSemver("1.1.0-rc.2", "1.1.0-rc.10")).toBeLessThan(0);
    expect(compareSemver("1.1.0-rc.1", "1.1.0")).toBeLessThan(0);
    expect(compareSemver("1.1.0", "1.1.1")).toBeLessThan(0);
    expect(compareSemver("1.1.1", "1.2.0-nightly.20261220")).toBeLessThan(0);
    expect(compareSemver("1.1.0-nightly.20261219", "1.1.0-rc.1")).toBeLessThan(0);
    expect(compareSemver("v1.1.0-rc.1+build.1", "1.1.0-rc.1+build.2")).toBe(0);
    expect(compareSemver("1.1.0-alpha.1", "1.1.0-alpha.1")).toBe(0);
    expect(compareSemver("1.1.0-alpha2", "1.1.0-alpha.10")).toBeGreaterThan(0);
  });

  test("rejects invalid semver strings", () => {
    expect(() => compareSemver("not-a-ver", "1.0.0")).toThrow();
  });
});

describe("computeDistTagUpdates", () => {
  test("rc publish fast-forwards older alpha & nightly while preserving newer nightly", () => {
    const planSdk = computeDistTagUpdates({
      publishedVersion: "1.1.0-rc.1",
      primaryTag: "rc",
      alreadyPublished: true,
      currentDistTags: {
        latest: "1.0.1",
        release: "1.0.1",
        alpha: "1.1.0-alpha.1",
        rc: "1.1.0-rc.1",
        nightly: "1.2.0-nightly.20261220",
      },
    });
    expect(planSdk.tagsToAdd).toEqual(["alpha"]);
    expect(planSdk.skippedNewer).toEqual([{ tag: "nightly", current: "1.2.0-nightly.20261220" }]);

    const planRin = computeDistTagUpdates({
      publishedVersion: "1.1.0-rc.1",
      primaryTag: "rc",
      alreadyPublished: true,
      currentDistTags: {
        latest: "1.0.1",
        release: "1.0.1",
        alpha: "1.1.0-alpha.1",
        rc: "1.1.0-rc.1",
        nightly: "1.0.2-nightly.20261219",
      },
    });
    expect(planRin.tagsToAdd).toEqual(["alpha", "nightly"]);
    expect(planRin.skippedNewer).toEqual([]);
  });

  test("stable latest publish always syncs release and cascades rc/alpha/nightly when older", () => {
    const plan = computeDistTagUpdates({
      publishedVersion: "1.1.0",
      primaryTag: "latest",
      alreadyPublished: false,
      currentDistTags: {
        latest: "1.0.1",
        release: "1.0.1",
        rc: "1.1.0-rc.1",
        alpha: "1.1.0-alpha.1",
        nightly: "1.1.0-rc.1",
      },
    });
    expect(plan.tagsToAdd).toEqual(["release", "rc", "alpha", "nightly"]);
    expect(plan.skippedNewer).toEqual([]);
  });

  test("patch release on older branch never downgrades newer minor rc/alpha/nightly", () => {
    const plan = computeDistTagUpdates({
      publishedVersion: "1.1.1",
      primaryTag: "latest",
      alreadyPublished: false,
      currentDistTags: {
        latest: "1.1.0",
        release: "1.1.0",
        rc: "1.2.0-rc.1",
        alpha: "1.2.0-rc.1",
        nightly: "1.2.0-nightly.20261225",
      },
    });
    expect(plan.tagsToAdd).toEqual(["release"]);
    expect(plan.skippedNewer).toEqual([
      { tag: "rc", current: "1.2.0-rc.1" },
      { tag: "alpha", current: "1.2.0-rc.1" },
      { tag: "nightly", current: "1.2.0-nightly.20261225" },
    ]);
  });

  test("fills missing downstream tags on brand-new package and stays idempotent when synced", () => {
    const brandNew = computeDistTagUpdates({
      publishedVersion: "1.1.0-rc.1",
      primaryTag: "rc",
      alreadyPublished: false,
      currentDistTags: {},
    });
    expect(brandNew.tagsToAdd).toEqual(["alpha", "nightly"]);

    const synced = computeDistTagUpdates({
      publishedVersion: "1.1.0-rc.1",
      primaryTag: "rc",
      alreadyPublished: true,
      currentDistTags: {
        rc: "1.1.0-rc.1",
        alpha: "1.1.0-rc.1",
        nightly: "1.1.0-rc.1",
      },
    });
    expect(synced.tagsToAdd).toEqual([]);
    expect(synced.skippedNewer).toEqual([]);
  });

  test("supports --no-cascade while preserving explicit extra tags and release alias", () => {
    const plan = computeDistTagUpdates({
      publishedVersion: "1.1.0-rc.1",
      primaryTag: "rc",
      alreadyPublished: true,
      currentDistTags: {
        alpha: "1.1.0-alpha.1",
        nightly: "1.0.2-nightly.20261219",
      },
      explicitExtraTags: ["alpha", "rc"],
      cascade: false,
    });
    expect(plan.tagsToAdd).toEqual(["rc", "alpha"]);
    expect(plan.skippedNewer).toEqual([]);
  });

  test("never downgrades newer primaryTag, release alias, or explicit extra tags", () => {
    const noCascade = computeDistTagUpdates({
      publishedVersion: "1.0.0",
      primaryTag: "latest",
      alreadyPublished: true,
      currentDistTags: {
        latest: "2.0.0",
        release: "2.0.0",
        rc: "2.1.0-rc.1",
        alpha: "0.9.0-alpha.1",
      },
      explicitExtraTags: ["rc", "alpha"],
      cascade: false,
    });
    expect(noCascade.tagsToAdd).toEqual(["alpha"]);
    expect(noCascade.skippedNewer).toEqual([
      { tag: "latest", current: "2.0.0" },
      { tag: "release", current: "2.0.0" },
      { tag: "rc", current: "2.1.0-rc.1" },
    ]);

    const withCascade = computeDistTagUpdates({
      publishedVersion: "1.0.0",
      primaryTag: "latest",
      alreadyPublished: true,
      currentDistTags: {
        latest: "2.0.0",
        release: "2.0.0",
        rc: "2.1.0-rc.1",
        alpha: "1.0.0",
        nightly: "0.9.0-nightly.1",
      },
      explicitExtraTags: ["rc"],
      cascade: true,
    });
    expect(withCascade.tagsToAdd).toEqual(["nightly"]);
    expect(withCascade.skippedNewer).toEqual([
      { tag: "latest", current: "2.0.0" },
      { tag: "release", current: "2.0.0" },
      { tag: "rc", current: "2.1.0-rc.1" },
    ]);
  });
});

describe("parseNpmViewDistTagsOutput", () => {
  test("returns empty map only for confirmed 404/not-found errors", () => {
    expect(
      parseNpmViewDistTagsOutput({
        pkgName: "@openrin/new-pkg",
        exitCode: 1,
        stdout: "",
        stderr:
          "npm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/@openrin%2fnew-pkg",
      }),
    ).toEqual({});
  });

  test("throws on transient network/registry failures, empty stdout, or malformed JSON", () => {
    expect(() =>
      parseNpmViewDistTagsOutput({
        pkgName: "@openrin/preset-blog",
        exitCode: 1,
        stdout: "",
        stderr: "npm error code ETIMEDOUT",
      }),
    ).toThrow(/Failed to fetch dist-tags/);
    expect(() =>
      parseNpmViewDistTagsOutput({
        pkgName: "@openrin/preset-blog",
        exitCode: 0,
        stdout: "  ",
        stderr: "",
      }),
    ).toThrow(/Empty stdout/);
    expect(() =>
      parseNpmViewDistTagsOutput({
        pkgName: "@openrin/preset-blog",
        exitCode: 0,
        stdout: "{bad json",
        stderr: "",
      }),
    ).toThrow(/Invalid JSON/);
  });

  test("parses valid dist-tags JSON object", () => {
    expect(
      parseNpmViewDistTagsOutput({
        pkgName: "@openrin/preset-blog",
        exitCode: 0,
        stdout: JSON.stringify({ latest: "1.2.3", nightly: "1.2.4-nightly.1" }),
        stderr: "",
      }),
    ).toEqual({ latest: "1.2.3", nightly: "1.2.4-nightly.1" });
  });
});
