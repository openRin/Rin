import type { RinTheme } from "@rin/theme-sdk";
import Entry from "./pages/Entry.astro";
import Home from "./pages/Home.astro";
import NotFound from "./pages/NotFound.astro";
import { themeNextSettingsSchema } from "./settings.ts";

export const themeNext: RinTheme = {
  id: "next",
  name: "Rin Next Editorial",
  version: "1.0.0",
  description: "Modern editorial minimalism focused on clean typography and zero-JS reading speed.",
  author: "Rin",
  settingsSchema: themeNextSettingsSchema,
  pages: {
    Home,
    Entry,
    NotFound,
  },
};

export { themeNextSettingsSchema };
export default themeNext;
