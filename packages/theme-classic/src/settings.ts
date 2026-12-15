import type { ThemeSettingsSchema } from "@rin/contracts/lite";

export const themeClassicSettingsSchema = [
  {
    key: "accentColor",
    label: "Theme Accent",
    type: "color",
    defaultValue: "#fc466b",
  },
  {
    key: "headerLayout",
    label: "Header Layout",
    type: "select",
    defaultValue: "classic",
    options: [
      { label: "Classic Floating Bar", value: "classic" },
      { label: "Compact Inline", value: "compact" },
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
] as const satisfies ThemeSettingsSchema;
