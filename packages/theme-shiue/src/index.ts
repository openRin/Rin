import { defineTheme } from "@rin/theme-sdk";
import { themeShiueMeta } from "./meta.ts";
import { Archive } from "./pages/Archive.tsx";
import { Entry } from "./pages/Entry.tsx";
import { Friends } from "./pages/Friends.tsx";
import { Home } from "./pages/Home.tsx";
import { Moments } from "./pages/Moments.tsx";
import { NotFound } from "./pages/NotFound.tsx";
import { Search } from "./pages/Search.tsx";
import { TagDetail } from "./pages/TagDetail.tsx";
import { Tags } from "./pages/Tags.tsx";
import { themeShiueSettingsSchema } from "./settings.ts";

export const themeShiue = defineTheme({
  ...themeShiueMeta,
  assets: {
    stylesheets: ["shiue"],
  },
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
});

export { themeShiueMeta, themeShiueSettingsSchema };
export default themeShiue;
