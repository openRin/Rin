import type { ThemeMetadata } from "@rin/contracts/lite";
import { themeClassicMeta } from "@rin/theme-classic/meta";
import type { RinTheme } from "@rin/theme-sdk";
import { themeShiueMeta } from "@rin/theme-shiue/meta";

export const THEME_METADATA_LIST: readonly ThemeMetadata[] = [themeClassicMeta, themeShiueMeta];

export async function loadActiveTheme(activeThemeId: string): Promise<RinTheme> {
  switch (activeThemeId) {
    case "shiue":
      return (await import("@rin/theme-shiue")).default;
    default:
      return (await import("@rin/theme-classic")).default;
  }
}
