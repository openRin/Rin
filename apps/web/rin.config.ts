import type { ThemeMetadata } from "@openrin/contracts/lite";
import { themeClassicMeta } from "@openrin/theme-classic/meta";
import type { RinTheme } from "@openrin/theme-sdk";
import {
  COMMUNITY_MODULES,
  COMMUNITY_THEME_METADATA_LIST,
  FORCED_MODULE_IDS,
  loadCommunityTheme,
} from "./src/generated/plugins.ts";

export { COMMUNITY_MODULES, FORCED_MODULE_IDS };

export const THEME_METADATA_LIST: readonly ThemeMetadata[] = [
  themeClassicMeta,
  ...COMMUNITY_THEME_METADATA_LIST,
];

export async function loadActiveTheme(activeThemeId: string): Promise<RinTheme> {
  const communityTheme = await loadCommunityTheme(activeThemeId);
  if (communityTheme) {
    return communityTheme;
  }

  return (await import("@openrin/theme-classic")).default;
}
