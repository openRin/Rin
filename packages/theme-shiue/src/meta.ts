import type { ThemeMetadata } from "@rin/contracts/lite";
import { themeShiueSettingsSchema } from "./settings.ts";

export const themeShiueMeta: ThemeMetadata = {
  id: "shiue",
  name: "Shiue",
  version: "1.0.0",
  description:
    "Minimalist sticky pill header, Peace-style Masonry waterfall cards, and rose-pink typography inspired by OXeu/shiue.",
  author: "Xeu / Rin",
  settingsSchema: themeShiueSettingsSchema,
};
