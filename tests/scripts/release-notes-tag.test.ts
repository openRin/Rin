import { describe, expect, test } from "bun:test";
import { pickPreviousReleaseTag } from "../../scripts/lib/release-notes-tag.ts";

describe("pickPreviousReleaseTag", () => {
  const baseTags = [
    "v0.3.1",
    "v0.3.2",
    "v1.0.1-alpha25",
    "v1.0.1-alpha30",
    "v1.0.1",
    "v1.0.1-dev.20261201",
    "v1.0.2-nightly.20261219",
    "sdk-v1.0.1-alpha8",
    "release-2026",
  ];

  test("v1.1.0-alpha.1 picks v1.0.1 and ignores nightly, dev, and sdk tags", () => {
    const tags = [...baseTags, "v1.1.0-alpha.1"];
    expect(pickPreviousReleaseTag(tags, "v1.1.0-alpha.1", "alpha")).toBe("v1.0.1");
  });

  test("v1.1.0-alpha.2 picks v1.1.0-alpha.1", () => {
    const tags = [...baseTags, "v1.1.0-alpha.1", "v1.1.0-alpha.2"];
    expect(pickPreviousReleaseTag(tags, "v1.1.0-alpha.2", "alpha")).toBe("v1.1.0-alpha.1");
  });

  test("v1.1.0-rc.1 picks v1.1.0-alpha.2 (or v1.0.1 when no alpha exists)", () => {
    const withAlpha = [...baseTags, "v1.1.0-alpha.1", "v1.1.0-alpha.2", "v1.1.0-rc.1"];
    expect(pickPreviousReleaseTag(withAlpha, "v1.1.0-rc.1", "rc")).toBe("v1.1.0-alpha.2");

    const withoutAlpha = [...baseTags, "v1.1.0-rc.1"];
    expect(pickPreviousReleaseTag(withoutAlpha, "v1.1.0-rc.1", "rc")).toBe("v1.0.1");
  });

  test("v1.1.0 release picks v1.0.1 and skips prerelease tags", () => {
    const tags = [...baseTags, "v1.1.0-alpha.1", "v1.1.0-alpha.2", "v1.1.0-rc.1", "v1.1.0"];
    expect(pickPreviousReleaseTag(tags, "v1.1.0", "release")).toBe("v1.0.1");
  });

  test("compares numeric and non-numeric prerelease identifiers per semver (v1.0.1-alpha30 vs v1.0.1-alpha.2)", () => {
    const tags = ["v1.0.1-alpha.2", "v1.0.1-alpha.10", "v1.0.1-alpha30", "v1.0.1-rc.1"];
    expect(pickPreviousReleaseTag(tags, "v1.0.1-alpha.10", "alpha")).toBe("v1.0.1-alpha.2");
    expect(pickPreviousReleaseTag(tags, "v1.0.1-alpha30", "alpha")).toBe("v1.0.1-alpha.10");
    expect(pickPreviousReleaseTag(tags, "v1.0.1-rc.1", "rc")).toBe("v1.0.1-alpha30");
  });

  test("returns null when no earlier matching tag exists or channel is unsupported", () => {
    expect(pickPreviousReleaseTag(["v1.0.1"], "v1.0.1", "release")).toBeNull();
    expect(pickPreviousReleaseTag(["v1.0.1-alpha.1"], "v1.0.1", "release")).toBeNull();
    expect(
      pickPreviousReleaseTag(
        ["v1.0.1-dev.1", "v1.0.1-nightly.20261219", "sdk-v0.9.0", "v1.0.1-alpha.1"],
        "v1.0.1-alpha.1",
        "alpha",
      ),
    ).toBeNull();
    expect(pickPreviousReleaseTag(baseTags, "v1.0.2-nightly.20261220", "nightly")).toBeNull();
    expect(pickPreviousReleaseTag(baseTags, "not-a-semver-tag", "release")).toBeNull();
  });
});
