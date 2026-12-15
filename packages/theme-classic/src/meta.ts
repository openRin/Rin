import type { ThemeMetadata } from "@rin/contracts/lite";
import { themeClassicSettingsSchema } from "./settings.ts";

export const themeClassicMeta: ThemeMetadata = {
  id: "classic",
  name: "Rin Classic",
  version: "1.0.0",
  description: "Refined classic rounded-card aesthetic preserving original Rin warmth.",
  author: "Rin",
  settingsSchema: themeClassicSettingsSchema,
};
