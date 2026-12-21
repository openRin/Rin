import { describe, expect, test } from "bun:test";
import { isNoOpMirrorHint, parseCacheScopeHeader } from "../mirror/paths.ts";

describe("r2-mirror embed cache scopes", () => {
  test("parses plugin scope with optional embed clause and standalone embed scope", () => {
    expect(parseCacheScopeHeader("plugin:downloads")).toEqual({
      scope: "plugin",
      pluginId: "downloads",
    });
    expect(parseCacheScopeHeader("plugin:downloads|embed:download:rin-cli")).toEqual({
      scope: "plugin",
      pluginId: "downloads",
      embedType: "download",
      embedKey: "rin-cli",
    });
    expect(parseCacheScopeHeader("plugin:polls|embed:poll")).toEqual({
      scope: "plugin",
      pluginId: "polls",
      embedType: "poll",
    });
    expect(parseCacheScopeHeader("embed:download:rin-cli")).toEqual({
      scope: "embed",
      embedType: "download",
      embedKey: "rin-cli",
    });
    expect(isNoOpMirrorHint({ scope: "embed", embedType: "download", embedKey: "rin-cli" })).toBe(
      false,
    );
    expect(isNoOpMirrorHint({ scope: "embed" })).toBe(true);
  });

  test("rejects malformed embed scopes without falling back to full rebuild", () => {
    expect(parseCacheScopeHeader("embed:BAD_TYPE:key")).toBeNull();
    expect(parseCacheScopeHeader("plugin:downloads|embed:bad type:key")).toEqual({
      scope: "plugin",
      pluginId: "downloads",
    });
  });
});
