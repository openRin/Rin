import type { ThemeMetadata } from "@rin/contracts/lite";
import { themeNextSettingsSchema } from "./settings.ts";

export const themeNextMeta: ThemeMetadata = {
  id: "next",
  name: "Rin Next Editorial",
  version: "1.0.0",
  description: "Modern editorial minimalism focused on clean typography and zero-JS reading speed.",
  author: "Rin",
  settingsSchema: themeNextSettingsSchema,
};
