import type { NotificationEventDefinition } from "@openrin/plugin-kernel/server";
import {
  defineCommentEvent,
  COMMENT_SAMPLE_BASE as SAMPLE_BASE,
  SAMPLE_COMMENT_AVATAR_URL,
} from "./notification-vars.ts";

const READER_APPROVED_VARIABLES = [
  "siteName",
  "entryTitle",
  "entrySlug",
  "author",
  "avatarUrl",
  "content",
  "url",
  "timestamp",
] as const;

const READER_REPLY_VARIABLES = [
  ...READER_APPROVED_VARIABLES,
  "parentAuthor",
  "parentContent",
] as const;

export const READER_COMMENT_NOTIFICATION_EVENTS: readonly NotificationEventDefinition[] = [
  defineCommentEvent({
    id: "comment.replyNotice",
    audience: "recipient",
    meta: {
      en: [
        "Reader Reply Notice",
        "Email sent to a commenter when their comment receives an approved reply",
      ],
      "zh-CN": ["读者回复提醒", "读者的评论收到已通过的回复时发送给原评论者的提醒邮件"],
      "zh-TW": ["讀者回覆提醒", "讀者的評論收到已通過的回覆時發送給原評論者的提醒郵件"],
      ja: ["読者への返信通知", "コメントに承認済みの返信があったときに元の投稿者へ送信するメール"],
    },
    templates: {
      "zh-CN": [
        "你的评论收到了回复 · {{entryTitle}}",
        "{{author}} 回复了你在《{{entryTitle}}》下的评论：\n\n原评论：\n> {{parentContent}}\n\n回复内容：\n{{content}}\n\n查看回复：{{url}}\n时间：{{timestamp}}\n\n此邮件由 {{siteName}} 自动发送，请勿直接回复。",
      ],
      "zh-TW": [
        "你的評論收到了回覆 · {{entryTitle}}",
        "{{author}} 回覆了你在《{{entryTitle}}》下的評論：\n\n原評論：\n> {{parentContent}}\n\n回覆內容：\n{{content}}\n\n查看回覆：{{url}}\n時間：{{timestamp}}\n\n此郵件由 {{siteName}} 自動發送，請勿直接回覆。",
      ],
      en: [
        "New reply to your comment · {{entryTitle}}",
        '{{author}} replied to your comment on "{{entryTitle}}":\n\nYour comment:\n> {{parentContent}}\n\nReply:\n{{content}}\n\nView reply: {{url}}\nTime: {{timestamp}}\n\nThis is an automated notification from {{siteName}}. Please do not reply directly.',
      ],
      ja: [
        "あなたのコメントに返信が届きました · {{entryTitle}}",
        "{{author}} が「{{entryTitle}}」のあなたのコメントに返信しました：\n\n元のコメント：\n> {{parentContent}}\n\n返信内容：\n{{content}}\n\n返信を見る：{{url}}\n時刻：{{timestamp}}\n\nこのメールは {{siteName}} から自動送信されています。直接返信しないでください。",
      ],
    },
    variables: READER_REPLY_VARIABLES,
    extractOpts: { pending: false, isReply: true, anchorCommentId: true },
    sample: {
      ...SAMPLE_BASE,
      isReply: true,
      recipientEmail: "alice@example.com",
      parentAuthor: "Alice",
      parentContent: "Great article! Thanks for sharing.",
      comment: {
        id: 2,
        parentId: 1,
        authorName: "Bob",
        authorAvatar: SAMPLE_COMMENT_AVATAR_URL,
        content: "Thanks for the thoughtful note!",
        status: "approved",
      },
    },
  }),
  defineCommentEvent({
    id: "comment.approvedNotice",
    audience: "recipient",
    meta: {
      en: [
        "Reader Approval Notice",
        "Email sent to a commenter when their pending comment is approved",
      ],
      "zh-CN": ["读者审核通过提醒", "待审核评论通过后发送给评论者的提醒邮件"],
      "zh-TW": ["讀者審核通過提醒", "待審核評論通過後發送給評論者的提醒郵件"],
      ja: ["読者への承認通知", "承認待ちコメントが承認されたときに投稿者へ送信するメール"],
    },
    templates: {
      "zh-CN": [
        "你的评论已通过审核 · {{entryTitle}}",
        "你在《{{entryTitle}}》下提交的评论已通过审核并公开展示：\n\n{{content}}\n\n查看评论：{{url}}\n时间：{{timestamp}}\n\n此邮件由 {{siteName}} 自动发送，请勿直接回复。",
      ],
      "zh-TW": [
        "你的評論已通過審核 · {{entryTitle}}",
        "你在《{{entryTitle}}》下提交的評論已通過審核並公開顯示：\n\n{{content}}\n\n查看評論：{{url}}\n時間：{{timestamp}}\n\n此郵件由 {{siteName}} 自動發送，請勿直接回覆。",
      ],
      en: [
        "Your comment has been approved · {{entryTitle}}",
        'Your comment on "{{entryTitle}}" has been approved and is now live:\n\n{{content}}\n\nView comment: {{url}}\nTime: {{timestamp}}\n\nThis is an automated notification from {{siteName}}. Please do not reply directly.',
      ],
      ja: [
        "あなたのコメントが承認されました · {{entryTitle}}",
        "「{{entryTitle}}」に投稿したコメントが承認され、公開されました：\n\n{{content}}\n\nコメントを見る：{{url}}\n時刻：{{timestamp}}\n\nこのメールは {{siteName}} から自動送信されています。直接返信しないでください。",
      ],
    },
    variables: READER_APPROVED_VARIABLES,
    extractOpts: { pending: false, anchorCommentId: true },
    sample: {
      ...SAMPLE_BASE,
      isReply: false,
      recipientEmail: "charlie@example.com",
      comment: {
        id: 4,
        authorName: "Charlie",
        authorAvatar: SAMPLE_COMMENT_AVATAR_URL,
        content: "Looking forward to reading more about this topic!",
        status: "approved",
      },
    },
  }),
];
