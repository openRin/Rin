import { describe, expect, test } from "bun:test";
import { resolveThemeSettings } from "@rin/theme-sdk";
import { themeShiueSettingsSchema } from "../settings.ts";

describe("@rin/theme-shiue settings", () => {
  test("provides authentic OXeu/shiue defaults and validates overrides cleanly", () => {
    const defaults = resolveThemeSettings(themeShiueSettingsSchema, {});
    expect(defaults.accentColor).toBe("#d61c59");
    expect(defaults.maxColumns).toBe("4");
    expect(defaults.enableMasonry).toBe(true);
    expect(defaults.footerSince).toBe("2020");
    expect(defaults.articleLicense).toBe("CC BY-NC-SA 4.0");

    const overridden = resolveThemeSettings(themeShiueSettingsSchema, {
      accentColor: "not-a-color",
      maxColumns: "3",
      enableMasonry: false,
      footerSince: "2022",
    });
    expect(overridden.accentColor).toBe("#d61c59");
    expect(overridden.maxColumns).toBe("3");
    expect(overridden.enableMasonry).toBe(false);
    expect(overridden.footerSince).toBe("2022");
  });
});
