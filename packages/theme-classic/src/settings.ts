import type { ThemeSettingsSchema } from "@rin/contracts/lite";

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
] as const satisfies ThemeSettingsSchema;
