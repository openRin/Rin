import { describe, expect, test } from "bun:test";
import {
  buildPublishManifest,
  rewriteDependencies,
  rewriteExportTarget,
} from "../lib/sdk-manifest.ts";

describe("SDK manifest builder", () => {
  test("rewrites TypeScript, TSX, and Less exports cleanly", () => {
    expect(rewriteExportTarget("./src/index.ts")).toEqual({
      types: "./index.d.ts",
      default: "./index.js",
    });
    expect(rewriteExportTarget("./src/jsx-runtime.ts")).toEqual({
      types: "./jsx-runtime.d.ts",
      default: "./jsx-runtime.js",
    });
    expect(rewriteExportTarget("./src/styles/tokens.less")).toBe("./styles/tokens.less");
  });

  test("resolves workspace:* dependencies to caret versions and strips private/dev fields", () => {
    const publishPkg = buildPublishManifest(
      {
        name: "@openrin/theme-sdk",
        version: "1.0.0",
        description: "Theme SDK",
        sideEffects: false,
        type: "module",
        license: "MIT",
        exports: {
          ".": "./src/index.ts",
          "./jsx-runtime": "./src/jsx-runtime.ts",
        },
        dependencies: {
          "@openrin/contracts": "workspace:*",
          "@openrin/i18n": "workspace:*",
          lucide: "^1.0.0",
        },
      },
      {
        "@openrin/contracts": "1.0.0",
        "@openrin/i18n": "1.2.0",
      },
    );

    expect(publishPkg.dependencies).toEqual({
      "@openrin/contracts": "^1.0.0",
      "@openrin/i18n": "^1.2.0",
      lucide: "^1.0.0",
    });
    expect(publishPkg.publishConfig).toEqual({ access: "public" });
    expect("private" in publishPkg).toBe(false);
    expect("devDependencies" in publishPkg).toBe(false);
  });

  test("throws when a workspace dependency version is missing", () => {
    expect(() =>
      rewriteDependencies({ "@openrin/unknown": "workspace:*" }, { "@openrin/contracts": "1.0.0" }),
    ).toThrow('Cannot resolve workspace dependency "@openrin/unknown"');
  });
});
