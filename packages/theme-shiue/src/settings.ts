import type { ThemeSettingsSchema } from "@rin/contracts/lite";

export const themeShiueSettingsSchema = [
  {
    key: "accentColor",
    label: "Accent Color",
    description: "Rose-pink link, active TOC, and license accent color",
    type: "color",
    defaultValue: "#d61c59",
  },
  {
    key: "maxColumns",
    label: "Max Masonry Columns",
    type: "select",
    defaultValue: "4",
    options: [
      { label: "2 Columns", value: "2" },
      { label: "3 Columns", value: "3" },
      { label: "4 Columns", value: "4" },
    ],
  },
  {
    key: "enableMasonry",
    label: "Enable Waterfall Masonry",
    type: "boolean",
    defaultValue: true,
  },
  {
    key: "footerSince",
    label: "Copyright Start Year",
    type: "text",
    defaultValue: "2020",
  },
  {
    key: "articleLicense",
    label: "Article License",
    type: "text",
    defaultValue: "CC BY-NC-SA 4.0",
  },
  {
    key: "articleLicenseUrl",
    label: "License URL",
    type: "text",
    defaultValue: "https://creativecommons.org/licenses/by-nc-sa/4.0/",
  },
] as const satisfies ThemeSettingsSchema;
