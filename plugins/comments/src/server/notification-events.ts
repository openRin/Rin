import type { SupportedLocale } from "@openrin/contracts";
import type {
  NotificationEventDefinition,
  NotificationEventTemplate,
} from "@openrin/plugin-kernel/server";
import { READER_COMMENT_NOTIFICATION_EVENTS } from "./notification-reader-events.ts";
import { extractCommentVars, truncateCommentExcerpt } from "./notification-vars.ts";

export { truncateCommentExcerpt };

const BASE_COMMENT_VARIABLES = [
  "siteName",
  "entryTitle",
  "entrySlug",
  "author",
  "content",
  "status",
  "statusLabel",
  "url",
  "adminUrl",
  "timestamp",
] as const;

const REPLY_COMMENT_VARIABLES = [
  ...BASE_COMMENT_VARIABLES,
  "parentAuthor",
  "parentContent",
] as const;

const PENDING_TEMPLATES: Record<SupportedLocale, NotificationEventTemplate> = {
  "zh-CN": {
    subject: "[{{siteName}}] 待审核评论：《{{entryTitle}}》",
    body: "{{author}} 在文章《{{entryTitle}}》提交了一条待审核评论：\n\n{{content}}\n\n前往审核：{{adminUrl}}\n文章链接：{{url}}\n时间：{{timestamp}}",
  },
  "zh-TW": {
    subject: "[{{siteName}}] 待審核留言：《{{entryTitle}}》",
    body: "{{author}} 在文章《{{entryTitle}}》提交了一則待審核留言：\n\n{{content}}\n\n前往審核：{{adminUrl}}\n文章連結：{{url}}\n時間：{{timestamp}}",
  },
  en: {
    subject: '[{{siteName}}] Comment pending review on "{{entryTitle}}"',
    body: '{{author}} submitted a comment awaiting moderation on "{{entryTitle}}":\n\n{{content}}\n\nReview in admin: {{adminUrl}}\nView entry: {{url}}\nTime: {{timestamp}}',
  },
  ja: {
    subject: "[{{siteName}}] 承認待ちコメント：「{{entryTitle}}」",
    body: "{{author}} が「{{entryTitle}}」に承認待ちのコメントを投稿しました：\n\n{{content}}\n\n管理画面で確認：{{adminUrl}}\n記事リンク：{{url}}\n時刻：{{timestamp}}",
  },
};

const REPLIED_TEMPLATES: Record<SupportedLocale, NotificationEventTemplate> = {
  "zh-CN": {
    subject: "[{{siteName}}] 《{{entryTitle}}》收到新回复",
    body: "{{author}} 回复了 {{parentAuthor}} 在《{{entryTitle}}》下的评论：\n\n{{content}}\n\n查看回复：{{url}}\n后台管理：{{adminUrl}}\n时间：{{timestamp}}",
  },
  "zh-TW": {
    subject: "[{{siteName}}] 《{{entryTitle}}》收到新回覆",
    body: "{{author}} 回覆了 {{parentAuthor}} 在《{{entryTitle}}》下的留言：\n\n{{content}}\n\n查看回覆：{{url}}\n後台管理：{{adminUrl}}\n時間：{{timestamp}}",
  },
  en: {
    subject: '[{{siteName}}] New reply on "{{entryTitle}}"',
    body: '{{author}} replied to {{parentAuthor}} on "{{entryTitle}}":\n\n{{content}}\n\nView reply: {{url}}\nManage in admin: {{adminUrl}}\nTime: {{timestamp}}',
  },
  ja: {
    subject: "[{{siteName}}] 「{{entryTitle}}」に新しい返信",
    body: "{{author}} が「{{entryTitle}}」で {{parentAuthor}} のコメントに返信しました：\n\n{{content}}\n\n返信を見る：{{url}}\n管理画面：{{adminUrl}}\n時刻：{{timestamp}}",
  },
};

const CREATED_TEMPLATES: Record<SupportedLocale, NotificationEventTemplate> = {
  "zh-CN": {
    subject: "[{{siteName}}] 《{{entryTitle}}》收到新留言",
    body: "{{author}} 在《{{entryTitle}}》留下了新评论：\n\n{{content}}\n\n查看评论：{{url}}\n后台管理：{{adminUrl}}\n时间：{{timestamp}}",
  },
  "zh-TW": {
    subject: "[{{siteName}}] 《{{entryTitle}}》收到新留言",
    body: "{{author}} 在《{{entryTitle}}》留下了新留言：\n\n{{content}}\n\n查看留言：{{url}}\n後台管理：{{adminUrl}}\n時間：{{timestamp}}",
  },
  en: {
    subject: '[{{siteName}}] New comment on "{{entryTitle}}"',
    body: '{{author}} left a new comment on "{{entryTitle}}":\n\n{{content}}\n\nView comment: {{url}}\nManage in admin: {{adminUrl}}\nTime: {{timestamp}}',
  },
  ja: {
    subject: "[{{siteName}}] 「{{entryTitle}}」に新しいコメント",
    body: "{{author}} が「{{entryTitle}}」に新しいコメントを投稿しました：\n\n{{content}}\n\nコメントを見る：{{url}}\n管理画面：{{adminUrl}}\n時刻：{{timestamp}}",
  },
};

const ADMIN_COMMENT_NOTIFICATION_EVENTS: readonly NotificationEventDefinition[] = [
  {
    id: "comment.pending",
    name: "Comment Pending Review",
    description:
      "Triggered when a submitted comment or reply requires moderation before publishing",
    audience: "admin",
    i18n: {
      en: {
        name: "Comment Pending Review",
        description:
          "Triggered when a submitted comment or reply requires moderation before publishing",
      },
      "zh-CN": { name: "评论待审核", description: "有新评论或回复进入待审核队列时触发" },
      "zh-TW": { name: "留言待審核", description: "有新留言或回覆進入待審核佇列時觸發" },
      ja: {
        name: "承認待ちコメント",
        description: "承認待ちの新規コメントまたは返信が投稿されたときに送信",
      },
    },
    variables: REPLY_COMMENT_VARIABLES,
    defaultTemplate: PENDING_TEMPLATES.en,
    defaultTemplates: PENDING_TEMPLATES,
    extractVars: (payload, ctx) => extractCommentVars(payload, ctx, { pending: true }),
    samplePayload: {
      entrySlug: "hello-rin",
      entryTitle: "Hello Rin",
      entryType: "post",
      isReply: false,
      comment: {
        id: 3,
        authorName: "Charlie",
        content: "Looking forward to reading more about this topic!",
        status: "pending",
      },
    },
  },
  {
    id: "comment.created",
    name: "New Comment",
    description: "Triggered when a new top-level comment is published",
    audience: "admin",
    i18n: {
      en: {
        name: "New Comment",
        description: "Triggered when a new top-level comment is published",
      },
      "zh-CN": { name: "收到新留言", description: "文章或页面收到新的公开评论时触发" },
      "zh-TW": { name: "收到新留言", description: "文章或頁面收到新的公開留言時觸發" },
      ja: {
        name: "新規コメント",
        description: "記事またはページに新しいコメントが公開されたときに送信",
      },
    },
    variables: BASE_COMMENT_VARIABLES,
    defaultTemplate: CREATED_TEMPLATES.en,
    defaultTemplates: CREATED_TEMPLATES,
    extractVars: (payload, ctx) => extractCommentVars(payload, ctx, { pending: false }),
    samplePayload: {
      entrySlug: "hello-rin",
      entryTitle: "Hello Rin",
      entryType: "post",
      isReply: false,
      comment: {
        id: 1,
        authorName: "Alice",
        content: "Great article! Thanks for sharing.",
        status: "approved",
      },
    },
  },
  {
    id: "comment.replied",
    name: "Comment Replied",
    description: "Triggered when an approved reply is posted to an existing comment",
    audience: "admin",
    i18n: {
      en: {
        name: "Comment Replied",
        description: "Triggered when an approved reply is posted to an existing comment",
      },
      "zh-CN": { name: "评论收到新回复", description: "已有评论收到新的公开回复时触发" },
      "zh-TW": { name: "留言收到新回覆", description: "既有留言收到新的公開回覆時觸發" },
      ja: {
        name: "コメントへの新着返信",
        description: "既存のコメントに新しい返信が公開されたときに送信",
      },
    },
    variables: REPLY_COMMENT_VARIABLES,
    defaultTemplate: REPLIED_TEMPLATES.en,
    defaultTemplates: REPLIED_TEMPLATES,
    extractVars: (payload, ctx) =>
      extractCommentVars(payload, ctx, { pending: false, isReply: true }),
    samplePayload: {
      entrySlug: "hello-rin",
      entryTitle: "Hello Rin",
      entryType: "post",
      isReply: true,
      parentAuthor: "Alice",
      parentContent: "Great article! Thanks for sharing.",
      comment: {
        id: 2,
        parentId: 1,
        authorName: "Bob",
        content: "I agree with this point!",
        status: "approved",
      },
    },
  },
];

export const COMMENT_NOTIFICATION_EVENTS: readonly NotificationEventDefinition[] = [
  ...ADMIN_COMMENT_NOTIFICATION_EVENTS,
  ...READER_COMMENT_NOTIFICATION_EVENTS,
];
