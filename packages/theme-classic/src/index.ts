import { defineTheme } from "@openrin/theme-sdk";
import { BaseLayout } from "./layouts/BaseLayout.tsx";
import { themeClassicMeta } from "./meta.ts";
import { Archive } from "./pages/Archive.tsx";
import { Categories } from "./pages/Categories.tsx";
import { CategoryDetail } from "./pages/CategoryDetail.tsx";
import { Entry } from "./pages/Entry.tsx";
import { Friends } from "./pages/Friends.tsx";
import { Home } from "./pages/Home.tsx";
import { Moments } from "./pages/Moments.tsx";
import { NotFound } from "./pages/NotFound.tsx";
import { Search } from "./pages/Search.tsx";
import { TagDetail } from "./pages/TagDetail.tsx";
import { Tags } from "./pages/Tags.tsx";
import { themeClassicSettingsSchema } from "./settings.ts";

export const themeClassic = defineTheme({
  ...themeClassicMeta,
  assets: {
    stylesheets: ["classic"],
  },
  Layout: BaseLayout,
  pages: {
    Home,
    Entry,
    Archive,
    Tags,
    TagDetail,
    Categories,
    CategoryDetail,
    Moments,
    Friends,
    Search,
    NotFound,
  },
});

export { themeClassicMeta, themeClassicSettingsSchema };
export default themeClassic;
