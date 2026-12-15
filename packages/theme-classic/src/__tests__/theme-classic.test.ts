import { describe, expect, test } from "bun:test";
import { resolveThemeSettings } from "@rin/theme-sdk";
import { themeClassicSettingsSchema } from "../settings.ts";
import { resolveClassicPalette } from "../theme-color.ts";

describe("@rin/theme-classic settings and palette", () => {
  test("provides authentic Rin Classic defaults and validates overrides cleanly", () => {
    const defaults = resolveThemeSettings(themeClassicSettingsSchema, {});
    expect(defaults.accentColor).toBe("#fc466b");
    expect(defaults.headerLayout).toBe("classic");
    expect(defaults.feedLayout).toBe("list");
    expect(defaults.feedCardVariant).toBe("default");

    const overridden = resolveThemeSettings(themeClassicSettingsSchema, {
      accentColor: "#336699",
      headerLayout: "compact",
      feedLayout: "masonry",
      feedCardVariant: "editorial",
    });
    expect(overridden.accentColor).toBe("#336699");
    expect(overridden.headerLayout).toBe("compact");
    expect(overridden.feedLayout).toBe("masonry");
    expect(overridden.feedCardVariant).toBe("editorial");

    const invalid = resolveThemeSettings(themeClassicSettingsSchema, {
      accentColor: "not-a-color",
      headerLayout: "unknown",
      feedCardVariant: "bad",
    });
    expect(invalid.accentColor).toBe("#fc466b");
    expect(invalid.headerLayout).toBe("classic");
    expect(invalid.feedCardVariant).toBe("default");
  });

  test("resolves palette RGB and darkened hover/active shades safely", () => {
    const defaultPalette = resolveClassicPalette(undefined);
    expect(defaultPalette).toEqual({
      theme: "#fc466b",
      themeRgb: "252 70 107",
      hover: "#b0314b",
      active: "#972a40",
    });

    const invalidPalette = resolveClassicPalette("red; } body { display: none");
    expect(invalidPalette.theme).toBe("#fc466b");

    const customPalette = resolveClassicPalette("#646464");
    expect(customPalette.themeRgb).toBe("100 100 100");
    expect(customPalette.hover).toBe("#464646");
    expect(customPalette.active).toBe("#3c3c3c");
  });
});
