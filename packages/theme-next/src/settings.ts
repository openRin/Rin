import type { ThemeSettingsSchema } from "@rin/contracts/lite";

export const themeNextSettingsSchema = [
  {
    key: "accentColor",
    label: "Accent Color",
    description: "Primary link and interactive highlight color",
    type: "color",
    defaultValue: "#18181b",
  },
  {
    key: "contentWidth",
    label: "Content Width",
    type: "select",
    defaultValue: "editorial",
    options: [
      { label: "Editorial (680px)", value: "editorial" },
      { label: "Comfortable (760px)", value: "comfortable" },
    ],
  },
  {
    key: "showReadingTime",
    label: "Show Reading Time",
    type: "boolean",
    defaultValue: true,
  },
  {
    key: "heroTagline",
    label: "Hero Subtitle",
    type: "text",
    defaultValue: "",
  },
] as const satisfies ThemeSettingsSchema;
