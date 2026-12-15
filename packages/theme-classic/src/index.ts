import type { RinTheme } from "@rin/theme-sdk";
import Entry from "./pages/Entry.astro";
import Home from "./pages/Home.astro";
import NotFound from "./pages/NotFound.astro";
import { themeClassicSettingsSchema } from "./settings.ts";

export const themeClassic: RinTheme = {
  id: "classic",
  name: "Rin Classic",
  version: "1.0.0",
  description: "Refined classic rounded-card aesthetic preserving original Rin warmth.",
  author: "Rin",
  settingsSchema: themeClassicSettingsSchema,
  pages: {
    Home,
    Entry,
    NotFound,
  },
};

export { themeClassicSettingsSchema };
export default themeClassic;
