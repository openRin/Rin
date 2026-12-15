import type { ThemeMetadata } from "@rin/contracts/lite";
import { themeClassicMeta } from "@rin/theme-classic/meta";
import type { RinTheme } from "@rin/theme-sdk";
import { themeShiueMeta } from "@rin/theme-shiue/meta";
import {
  COMMUNITY_MODULE_MANIFESTS,
  COMMUNITY_MODULES,
  COMMUNITY_THEME_METADATA_LIST,
  loadCommunityTheme,
} from "./src/generated/plugins.ts";

export { COMMUNITY_MODULE_MANIFESTS, COMMUNITY_MODULES };

export const THEME_METADATA_LIST: readonly ThemeMetadata[] = [
  themeClassicMeta,
  themeShiueMeta,
  ...COMMUNITY_THEME_METADATA_LIST,
];

export async function loadActiveTheme(activeThemeId: string): Promise<RinTheme> {
  const communityTheme = await loadCommunityTheme(activeThemeId);
  if (communityTheme) {
    return communityTheme;
  }

  switch (activeThemeId) {
    case "shiue":
      return (await import("@rin/theme-shiue")).default;
    default:
      return (await import("@rin/theme-classic")).default;
  }
}
