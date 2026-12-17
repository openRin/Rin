import type { NotificationEventDefinition } from "@openrin/plugin-kernel/server";

export const BUILTIN_NOTIFICATION_EVENTS: readonly NotificationEventDefinition[] = [
  {
    id: "test.ping",
    name: "Test Notification",
    description: "Manual test message sent from the Notifications admin page",
    i18n: {
      "zh-CN": { name: "测试通知", description: "从后台通知中心手动发送测试消息" },
      "zh-TW": { name: "測試通知", description: "從後台通知中心手動發送測試訊息" },
      ja: { name: "テスト通知", description: "管理画面から手動で送信するテスト通知" },
    },
    variables: ["siteName", "title", "content", "url"],
    samplePayload: {
      message: "This is a test notification from Rin.",
    },
  },
];
