import type { ThemeMetadata } from "@openrin/contracts/lite";
import { themeClassicSettingsSchema } from "./settings.ts";

export const themeClassicMeta: ThemeMetadata = {
  id: "classic",
  name: "Rin Classic",
  version: "1.0.0",
  description: "Classic floating navbar, soft canvas, and borderless rounded cards.",
  i18n: {
    "zh-CN": {
      name: "Rin Classic",
      description: "经典悬浮导航栏、柔和画布与无边框圆角卡片。",
    },
    "zh-TW": {
      name: "Rin Classic",
      description: "經典懸浮導覽列、柔和畫布與無邊框圓角卡片。",
    },
    ja: {
      name: "Rin Classic",
      description: "フローティングナビ、柔らかな背景、枠線なしの丸角カード。",
    },
  },
  author: "Rin",
  builtInThemeToggle: true,
  settingsSchema: themeClassicSettingsSchema,
};

export default themeClassicMeta;
