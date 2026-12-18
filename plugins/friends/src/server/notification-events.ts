import type { SupportedLocale } from "@openrin/contracts";
import type {
  NotificationEventDefinition,
  NotificationEventTemplate,
} from "@openrin/plugin-kernel/server";

const FRIEND_STATUS_LABELS: Record<string, Record<SupportedLocale, string>> = {
  pending: {
    en: "Pending review",
    "zh-CN": "待审核",
    "zh-TW": "待審核",
    ja: "承認待ち",
  },
  approved: {
    en: "Approved",
    "zh-CN": "已通过",
    "zh-TW": "已通過",
    ja: "承認済み",
  },
  rejected: {
    en: "Rejected",
    "zh-CN": "已拒绝",
    "zh-TW": "已拒絕",
    ja: "却下済み",
  },
};

function localizeFriendStatus(status: string, locale?: SupportedLocale): string {
  const entry = FRIEND_STATUS_LABELS[status];
  if (!entry) return status;
  return entry[locale ?? "en"] ?? entry.en;
}

const FRIEND_APPLIED_TEMPLATES: Record<SupportedLocale, NotificationEventTemplate> = {
  "zh-CN": {
    subject: "[{{siteName}}] 收到新的友链申请：{{title}}",
    body: "{{title}} 提交了友链申请（{{statusLabel}}）：\n\n站点简介：{{description}}\n站点地址：{{siteUrl}}\n\n前往处理：{{adminUrl}}\n时间：{{timestamp}}",
  },
  "zh-TW": {
    subject: "[{{siteName}}] 收到新的友鏈申請：{{title}}",
    body: "{{title}} 提交了友鏈申請（{{statusLabel}}）：\n\n站點簡介：{{description}}\n站點網址：{{siteUrl}}\n\n前往處理：{{adminUrl}}\n時間：{{timestamp}}",
  },
  en: {
    subject: "[{{siteName}}] New friend link application: {{title}}",
    body: "{{title}} applied for a friend link ({{statusLabel}}):\n\nDescription: {{description}}\nSite URL: {{siteUrl}}\n\nManage in admin: {{adminUrl}}\nTime: {{timestamp}}",
  },
  ja: {
    subject: "[{{siteName}}] 新しい相互リンク申請：{{title}}",
    body: "{{title}} から相互リンク申請が届きました（{{statusLabel}}）：\n\nサイト紹介：{{description}}\nサイト URL：{{siteUrl}}\n\n管理画面で確認：{{adminUrl}}\n時刻：{{timestamp}}",
  },
};

export const FRIEND_NOTIFICATION_EVENTS: readonly NotificationEventDefinition[] = [
  {
    id: "friend.applied",
    name: "Friend Link Application",
    description: "Triggered when someone submits a friend link application",
    i18n: {
      en: {
        name: "Friend Link Application",
        description: "Triggered when someone submits a friend link application",
      },
      "zh-CN": { name: "收到友链申请", description: "有人提交友情链接申请时触发" },
      "zh-TW": { name: "收到友鏈申請", description: "有人提交友情連結申請時觸發" },
      ja: { name: "相互リンク申請", description: "リンク申請が送信されたときに送信" },
    },
    variables: [
      "siteName",
      "title",
      "author",
      "description",
      "content",
      "siteUrl",
      "url",
      "status",
      "statusLabel",
      "adminUrl",
      "timestamp",
    ],
    defaultTemplate: FRIEND_APPLIED_TEMPLATES.en,
    defaultTemplates: FRIEND_APPLIED_TEMPLATES,
    extractVars(payload, { siteOrigin, locale }) {
      const friend = (payload.friend as Record<string, unknown> | undefined) ?? {};
      const name = String(friend.name ?? "").trim();
      const description = String(friend.description ?? "");
      const origin = siteOrigin.trim().replace(/\/+$/, "");
      const fallbackUrl = origin ? `${origin}/friends` : "/friends";
      const siteUrl = String(friend.siteUrl ?? "").trim() || fallbackUrl;
      const status = String(friend.status ?? "pending");
      const adminUrl = origin ? `${origin}/admin/friends` : "/admin/friends";

      return {
        title: name,
        author: name,
        description,
        content: description,
        siteUrl,
        url: siteUrl,
        status,
        statusLabel: localizeFriendStatus(status, locale),
        adminUrl,
      };
    },
    samplePayload: {
      friend: {
        id: 1,
        name: "Example Blog",
        siteUrl: "https://example.org",
        description: "Notes on edge computing and web engineering.",
        status: "pending",
      },
    },
  },
];
