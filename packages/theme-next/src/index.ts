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
    Archive,
    Tags,
    TagDetail,
    Moments,
    Friends,
    Search,
    NotFound,
  },
};

export { themeNextSettingsSchema };
export default themeNext;
