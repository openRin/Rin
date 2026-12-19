import { describe, expect, test } from "bun:test";
import { buildPublishManifest, type SourcePackageJson } from "../../scripts/lib/blog-manifest.ts";

function makeSource(overrides: Partial<SourcePackageJson> = {}): SourcePackageJson {
  return {
    name: "@openrin/preset-blog",
    version: "1.2.0-dev",
    main: "./src/index.ts",
    exports: { ".": "./src/index.ts" },
    ...overrides,
  };
}

describe("buildPublishManifest rinCommitSha", () => {
  test("stamps normalized 7-char lowercase rinCommitSha on dev @openrin/preset-blog", () => {
    const fromFullUpper = buildPublishManifest(
      makeSource({ version: "1.2.0-dev" }),
      {},
      { commitSha: "  57CA06CBED1A6AB206DDFFC8C83B46FEC778DCEA\n" },
    );
    expect(fromFullUpper.rinCommitSha).toBe("57ca06c");

    const fromShort = buildPublishManifest(
      makeSource({ version: "1.2.0-dev.1" }),
      {},
      { commitSha: "AbCd123" },
    );
    expect(fromShort.rinCommitSha).toBe("abcd123");
  });

  test("omits rinCommitSha for non-dev @openrin/preset-blog versions", () => {
    for (const version of ["1.2.0", "1.1.0-alpha.1", "1.1.0-nightly.20261219", "1.2.0-develop"]) {
      const manifest = buildPublishManifest(
        makeSource({ version }),
        {},
        { commitSha: "57ca06cbed1a6ab206ddffc8c83b46fec778dcea" },
      );
      expect("rinCommitSha" in manifest).toBe(false);
      expect(manifest.rinCommitSha).toBeUndefined();
    }
  });

  test("omits rinCommitSha for non-preset packages even on dev versions", () => {
    for (const name of [
      "@openrin/blog-core",
      "@openrin/theme-classic",
      "@openrin/plugin-entries",
    ]) {
      const manifest = buildPublishManifest(
        makeSource({ name, version: "1.2.0-dev" }),
        {},
        { commitSha: "57ca06c" },
      );
      expect("rinCommitSha" in manifest).toBe(false);
      expect(manifest.rinCommitSha).toBeUndefined();
    }
  });

  test("omits rinCommitSha when commitSha is missing or invalid", () => {
    const invalidShas = [
      undefined,
      null,
      "",
      "   ",
      "57ca06",
      "57ca06g",
      "57ca06c-dirty",
      "a".repeat(41),
    ];
    for (const commitSha of invalidShas) {
      const manifest = buildPublishManifest(
        makeSource({ version: "1.2.0-dev" }),
        {},
        { commitSha },
      );
      expect("rinCommitSha" in manifest).toBe(false);
      expect(manifest.rinCommitSha).toBeUndefined();
    }

    const withoutOptions = buildPublishManifest(makeSource({ version: "1.2.0-dev" }), {});
    expect("rinCommitSha" in withoutOptions).toBe(false);
  });
});
