import type { ThemeMetadata, ThemeSettingsSchema } from "@openrin/contracts/lite";

export const themeStatusSettingsSchema: ThemeSettingsSchema = [
  {
    key: "brandTagline",
    label: "Header Tagline",
    type: "text",
    defaultValue: "",
  },
  {
    key: "showLatency",
    label: "Show Latency Metrics",
    type: "boolean",
    defaultValue: true,
  },
  {
    key: "compactMode",
    label: "Compact Layout",
    type: "boolean",
    defaultValue: false,
  },
  {
    key: "footerText",
    label: "Custom Footer Text",
    type: "text",
    defaultValue: "",
  },
];

export const themeStatusMeta: ThemeMetadata = {
  id: "status",
  name: "Edge Status",
  version: "1.0.0",
  description:
    "Clean operational status theme with minimal top bar, high-contrast status cards, and dark mode.",
  i18n: {
    "zh-CN": {
      name: "Edge Status",
      description: "专为服务监控与状态页设计的极简运维主题，支持暗色模式与紧凑视图。",
    },
    "zh-TW": {
      name: "Edge Status",
      description: "專為服務監控與狀態頁設計的極簡維運主題，支援深色模式與緊湊檢視。",
    },
    ja: {
      name: "Edge Status",
      description:
        "サービス監視とステータスページ向けのクリーンな運用テーマ（ダークモード・コンパクト表示対応）。",
    },
  },
  author: "Rin",
  settingsSchema: themeStatusSettingsSchema,
};

export default themeStatusMeta;
