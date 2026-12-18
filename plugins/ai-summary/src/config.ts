import type { PluginConfigSchema } from "@openrin/plugin-kernel/schema";

export const AI_SUMMARY_CONFIG_SCHEMA: PluginConfigSchema = [
  {
    key: "autoSummarizeOnPublish",
    label: "Auto-summarize on publish",
    description: "Automatically enqueue an AI summary when a post is published",
    i18n: {
      "zh-CN": {
        label: "发布时自动生成摘要",
        description: "文章发布时自动将 AI 摘要任务加入队列",
      },
      "zh-TW": {
        label: "發布時自動產生摘要",
        description: "文章發布時自動將 AI 摘要任務加入佇列",
      },
      ja: {
        label: "公開時に自動で要約を生成",
        description: "記事の公開時に AI 要約ジョブを自動でキューに追加します",
      },
    },
    type: "boolean",
    defaultValue: false,
  },
];

export default AI_SUMMARY_CONFIG_SCHEMA;
