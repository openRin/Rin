import type { ThemeSettingsSchema } from "@openrin/contracts/lite";

export const themeClassicSettingsSchema = [
  {
    key: "accentColor",
    label: "Accent Color",
    type: "color",
    defaultValue: "#fc466b",
  },
  {
    key: "headerLayout",
    label: "Header Layout",
    type: "select",
    defaultValue: "classic",
    options: [
      { label: "Floating Bar", value: "classic" },
      { label: "Compact", value: "compact" },
    ],
  },
  {
    key: "headerBehavior",
    label: "Header Behavior",
    type: "select",
    defaultValue: "fixed",
    options: [
      { label: "Fixed", value: "fixed" },
      { label: "Static", value: "static" },
      { label: "Hide on scroll", value: "reveal" },
    ],
  },
  {
    key: "feedLayout",
    label: "Feed Layout",
    type: "select",
    defaultValue: "list",
    options: [
      { label: "Card List", value: "list" },
      { label: "Two-Column Grid", value: "masonry" },
    ],
  },
  {
    key: "feedCardVariant",
    label: "Card Style",
    type: "select",
    defaultValue: "default",
    options: [
      { label: "Default Card", value: "default" },
      { label: "Editorial Card", value: "editorial" },
    ],
  },
  {
    key: "showCoverInList",
    label: "Show Cover Image in List",
    type: "boolean",
    defaultValue: true,
  },
  {
    key: "showCoverInEntry",
    label: "Show Cover Image in Entry",
    type: "boolean",
    defaultValue: false,
  },
  {
    key: "invertSvgLogoInDark",
    label: "Invert SVG Logo in Dark Mode",
    type: "boolean",
    defaultValue: true,
  },
  {
    key: "showAdminEntry",
    label: "Show Admin Entry",
    type: "boolean",
    defaultValue: true,
  },
] as const satisfies ThemeSettingsSchema;
