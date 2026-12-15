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
import { themeShiueSettingsSchema } from "./settings.ts";

export const themeShiue: RinTheme = {
  id: "shiue",
  name: "Shiue",
  version: "1.0.0",
  description:
    "Minimalist sticky pill header, Peace-style Masonry waterfall cards, and rose-pink typography inspired by OXeu/shiue.",
  author: "Xeu / Rin",
  settingsSchema: themeShiueSettingsSchema,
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

export { themeShiueSettingsSchema };
export default themeShiue;
