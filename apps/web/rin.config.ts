import type { ThemeMetadata } from "@rin/contracts/lite";
import { themeClassicMeta } from "@rin/theme-classic/meta";
import { themeNextMeta } from "@rin/theme-next/meta";
import type { RinTheme } from "@rin/theme-sdk";
import { themeShiueMeta } from "@rin/theme-shiue/meta";

export const THEME_METADATA_LIST: readonly ThemeMetadata[] = [
  themeNextMeta,
  themeClassicMeta,
  themeShiueMeta,
];

export async function loadActiveTheme(activeThemeId: string): Promise<RinTheme> {
  switch (activeThemeId) {
    case "shiue":
      return (await import("@rin/theme-shiue")).default;
    case "classic":
      return (await import("@rin/theme-classic")).default;
    default:
      return (await import("@rin/theme-next")).default;
  }
}
