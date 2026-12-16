import { describe, expect, test } from "bun:test";
import { BUILTIN_FEATURE_MANIFESTS } from "@openrin/contracts";
import { isModuleEnabled, moduleStates, setModuleStates } from "../lib/modules.ts";

describe("Admin reactive module states", () => {
  test("initializes defaults from BUILTIN_FEATURE_MANIFESTS and updates reactively", () => {
    for (const manifest of BUILTIN_FEATURE_MANIFESTS) {
      expect(moduleStates.value[manifest.id]).toBe(manifest.defaultEnabled);
    }

    expect(isModuleEnabled("importer")).toBe(true);
    expect(isModuleEnabled("comments")).toBe(true);
    expect(isModuleEnabled("ai-summary")).toBe(false);

    setModuleStates({ importer: false, comments: false, "ai-summary": true });

    expect(isModuleEnabled("importer")).toBe(false);
    expect(isModuleEnabled("comments")).toBe(false);
    expect(isModuleEnabled("friends")).toBe(true);
    expect(isModuleEnabled("ai-summary")).toBe(true);
  });
});
