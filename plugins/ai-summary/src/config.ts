import type { PluginConfigSchema } from "@openrin/plugin-kernel/schema";

export const AI_SUMMARY_CONFIG_SCHEMA: PluginConfigSchema = [
  {
    key: "autoSummarizeOnPublish",
    label: "Auto-summarize on publish",
    description: "Automatically enqueue an AI summary when a post is published",
    type: "boolean",
    defaultValue: false,
  },
];

export default AI_SUMMARY_CONFIG_SCHEMA;
