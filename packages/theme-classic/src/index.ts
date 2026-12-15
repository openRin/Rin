import type { RinTheme } from "@rin/theme-sdk";
import Archive from "./pages/Archive.astro";
import Entry from "./pages/Entry.astro";
import Friends from "./pages/Friends.astro";
import Home from "./pages/Home.astro";
import Moments from "./pages/Moments.astro";
import NotFound from "./pages/NotFound.astro";
import Search from "./pages/Search.astro";
import TagDetail from "./pages/TagDetail.astro";
import Tags from "./pages/Tags.astro";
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
    Archive,
    Tags,
    TagDetail,
    Moments,
    Friends,
    Search,
    NotFound,
  },
};

export { themeClassicSettingsSchema };
export default themeClassic;
