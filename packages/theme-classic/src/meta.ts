import type { ThemeMetadata } from "@openrin/contracts/lite";
import { themeClassicSettingsSchema } from "./settings.ts";

export const themeClassicMeta: ThemeMetadata = {
  id: "classic",
  name: "Rin Classic",
  version: "1.0.0",
  description: "Classic floating navbar, soft canvas, and borderless rounded cards.",
  author: "Rin",
  settingsSchema: themeClassicSettingsSchema,
};
