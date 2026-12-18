import type { SupportedLocale } from "@openrin/contracts";
import type {
  NotificationEventDefinition,
  NotificationEventTemplate,
} from "@openrin/plugin-kernel/server";
import { extractCommentVars } from "./notification-vars.ts";

const READER_REPLY_VARIABLES = [
  "siteName",
  "entryTitle",
  "entrySlug",
  "author",
  "parentAuthor",
  "parentContent",
  "content",
  "url",
  "timestamp",
] as const;

const READER_APPROVED_VARIABLES = [
  "siteName",
  "entryTitle",
  "entrySlug",
  "author",
  "content",
  "url",
  "timestamp",
] as const;

const REPLY_NOTICE_TEMPLATES: Record<SupportedLocale, NotificationEventTemplate> = {
  "zh-CN": {
    subject: "你的评论收到了回复 · {{entryTitle}}",
    body: "{{author}} 回复了你在《{{entryTitle}}》下的评论：\n\n原评论：\n> {{parentContent}}\n\n回复内容：\n{{content}}\n\n查看回复：{{url}}\n时间：{{timestamp}}\n\n此邮件由 {{siteName}} 自动发送，请勿直接回复。",
  },
  "zh-TW": {
    subject: "你的評論收到了回覆 · {{entryTitle}}",
    body: "{{author}} 回覆了你在《{{entryTitle}}》下的評論：\n\n原評論：\n> {{parentContent}}\n\n回覆內容：\n{{content}}\n\n查看回覆：{{url}}\n時間：{{timestamp}}\n\n此郵件由 {{siteName}} 自動發送，請勿直接回覆。",
  },
  en: {
    subject: "New reply to your comment · {{entryTitle}}",
    body: '{{author}} replied to your comment on "{{entryTitle}}":\n\nYour comment:\n> {{parentContent}}\n\nReply:\n{{content}}\n\nView reply: {{url}}\nTime: {{timestamp}}\n\nThis is an automated notification from {{siteName}}. Please do not reply directly.',
  },
  ja: {
    subject: "あなたのコメントに返信が届きました · {{entryTitle}}",
    body: "{{author}} が「{{entryTitle}}」のあなたのコメントに返信しました：\n\n元のコメント：\n> {{parentContent}}\n\n返信内容：\n{{content}}\n\n返信を見る：{{url}}\n時刻：{{timestamp}}\n\nこのメールは {{siteName}} から自動送信されています。直接返信しないでください。",
  },
};

const APPROVED_NOTICE_TEMPLATES: Record<SupportedLocale, NotificationEventTemplate> = {
  "zh-CN": {
    subject: "你的评论已通过审核 · {{entryTitle}}",
    body: "你在《{{entryTitle}}》下提交的评论已通过审核并公开展示：\n\n{{content}}\n\n查看评论：{{url}}\n时间：{{timestamp}}\n\n此邮件由 {{siteName}} 自动发送，请勿直接回复。",
  },
  "zh-TW": {
    subject: "你的評論已通過審核 · {{entryTitle}}",
    body: "你在《{{entryTitle}}》下提交的評論已通過審核並公開顯示：\n\n{{content}}\n\n查看評論：{{url}}\n時間：{{timestamp}}\n\n此郵件由 {{siteName}} 自動發送，請勿直接回覆。",
  },
  en: {
    subject: "Your comment has been approved · {{entryTitle}}",
    body: 'Your comment on "{{entryTitle}}" has been approved and is now live:\n\n{{content}}\n\nView comment: {{url}}\nTime: {{timestamp}}\n\nThis is an automated notification from {{siteName}}. Please do not reply directly.',
  },
  ja: {
    subject: "あなたのコメントが承認されました · {{entryTitle}}",
    body: "「{{entryTitle}}」に投稿したコメントが承認され、公開されました：\n\n{{content}}\n\nコメントを見る：{{url}}\n時刻：{{timestamp}}\n\nこのメールは {{siteName}} から自動送信されています。直接返信しないでください。",
  },
};

export const READER_COMMENT_NOTIFICATION_EVENTS: readonly NotificationEventDefinition[] = [
  {
    id: "comment.replyNotice",
    name: "Reader Reply Notice",
    description: "Email sent to a commenter when their comment receives an approved reply",
    audience: "recipient",
    i18n: {
      en: {
        name: "Reader Reply Notice",
        description: "Email sent to a commenter when their comment receives an approved reply",
      },
      "zh-CN": {
        name: "读者回复提醒",
        description: "读者的评论收到已通过的回复时发送给原评论者的提醒邮件",
      },
      "zh-TW": {
        name: "讀者回覆提醒",
        description: "讀者的評論收到已通過的回覆時發送給原評論者的提醒郵件",
      },
      ja: {
        name: "読者への返信通知",
        description: "コメントに承認済みの返信があったときに元の投稿者へ送信するメール",
      },
    },
    variables: READER_REPLY_VARIABLES,
    defaultTemplate: REPLY_NOTICE_TEMPLATES.en,
    defaultTemplates: REPLY_NOTICE_TEMPLATES,
    extractVars: (payload, ctx) =>
      extractCommentVars(payload, ctx, { pending: false, isReply: true, anchorCommentId: true }),
    samplePayload: {
      entrySlug: "hello-rin",
      entryTitle: "Hello Rin",
      entryType: "post",
      isReply: true,
      recipientEmail: "alice@example.com",
      parentAuthor: "Alice",
      parentContent: "Great article! Thanks for sharing.",
      comment: {
        id: 2,
        parentId: 1,
        authorName: "Bob",
        content: "Thanks for the thoughtful note!",
        status: "approved",
      },
    },
  },
  {
    id: "comment.approvedNotice",
    name: "Reader Approval Notice",
    description: "Email sent to a commenter when their pending comment is approved",
    audience: "recipient",
    i18n: {
      en: {
        name: "Reader Approval Notice",
        description: "Email sent to a commenter when their pending comment is approved",
      },
      "zh-CN": {
        name: "读者审核通过提醒",
        description: "待审核评论通过后发送给评论者的提醒邮件",
      },
      "zh-TW": {
        name: "讀者審核通過提醒",
        description: "待審核評論通過後發送給評論者的提醒郵件",
      },
      ja: {
        name: "読者への承認通知",
        description: "承認待ちコメントが承認されたときに投稿者へ送信するメール",
      },
    },
    variables: READER_APPROVED_VARIABLES,
    defaultTemplate: APPROVED_NOTICE_TEMPLATES.en,
    defaultTemplates: APPROVED_NOTICE_TEMPLATES,
    extractVars: (payload, ctx) =>
      extractCommentVars(payload, ctx, { pending: false, anchorCommentId: true }),
    samplePayload: {
      entrySlug: "hello-rin",
      entryTitle: "Hello Rin",
      entryType: "post",
      isReply: false,
      recipientEmail: "charlie@example.com",
      comment: {
        id: 4,
        authorName: "Charlie",
        content: "Looking forward to reading more about this topic!",
        status: "approved",
      },
    },
  },
];
