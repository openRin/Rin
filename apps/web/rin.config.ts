import type { ThemeMetadata } from "@openrin/contracts/lite";
import { themeClassicMeta } from "@openrin/theme-classic/meta";
import type { RinTheme } from "@openrin/theme-sdk";
import {
  BUNDLED_THEME_METADATA_LIST,
  FORCED_MODULE_IDS,
  loadBundledTheme,
} from "./src/generated/ssr-plugins.ts";

export { FORCED_MODULE_IDS };

export const THEME_METADATA_LIST: readonly ThemeMetadata[] = [
  themeClassicMeta,
  ...BUNDLED_THEME_METADATA_LIST,
];

export async function loadActiveTheme(activeThemeId: string): Promise<RinTheme> {
  const bundledTheme = await loadBundledTheme(activeThemeId);
  if (bundledTheme) {
    return bundledTheme;
  }

  return (await import("@openrin/theme-classic")).default;
}
