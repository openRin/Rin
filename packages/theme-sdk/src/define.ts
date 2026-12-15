import type { ThemeMetadata } from "@rin/contracts/lite";
import type { RinTheme } from "./types.ts";

export function defineTheme(theme: RinTheme): RinTheme {
  return theme;
}

export function defineThemeMeta(meta: ThemeMetadata): ThemeMetadata {
  return meta;
}
