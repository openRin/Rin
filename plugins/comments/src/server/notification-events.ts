import type { NotificationEventDefinition } from "@openrin/plugin-kernel/server";
import { READER_COMMENT_NOTIFICATION_EVENTS } from "./notification-reader-events.ts";
import {
  defineCommentEvent,
  COMMENT_SAMPLE_BASE as SAMPLE_BASE,
  SAMPLE_COMMENT_AVATAR_URL,
  truncateCommentExcerpt,
} from "./notification-vars.ts";

export { truncateCommentExcerpt };

const BASE_COMMENT_VARIABLES = [
  "siteName",
  "entryTitle",
  "entrySlug",
  "author",
  "avatarUrl",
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

const ADMIN_COMMENT_NOTIFICATION_EVENTS: readonly NotificationEventDefinition[] = [
  defineCommentEvent({
    id: "comment.pending",
    audience: "admin",
    meta: {
      en: [
        "Comment Pending Review",
        "Triggered when a submitted comment or reply requires moderation before publishing",
      ],
      "zh-CN": ["评论待审核", "有新评论或回复进入待审核队列时触发"],
      "zh-TW": ["留言待審核", "有新留言或回覆進入待審核佇列時觸發"],
      ja: ["承認待ちコメント", "承認待ちの新規コメントまたは返信が投稿されたときに送信"],
    },
    templates: {
      "zh-CN": [
        "[{{siteName}}] 待审核评论：《{{entryTitle}}》",
        "{{author}} 在文章《{{entryTitle}}》提交了一条待审核评论：\n\n{{content}}\n\n前往审核：{{adminUrl}}\n文章链接：{{url}}\n时间：{{timestamp}}",
      ],
      "zh-TW": [
        "[{{siteName}}] 待審核留言：《{{entryTitle}}》",
        "{{author}} 在文章《{{entryTitle}}》提交了一則待審核留言：\n\n{{content}}\n\n前往審核：{{adminUrl}}\n文章連結：{{url}}\n時間：{{timestamp}}",
      ],
      en: [
        '[{{siteName}}] Comment pending review on "{{entryTitle}}"',
        '{{author}} submitted a comment awaiting moderation on "{{entryTitle}}":\n\n{{content}}\n\nReview in admin: {{adminUrl}}\nView entry: {{url}}\nTime: {{timestamp}}',
      ],
      ja: [
        "[{{siteName}}] 承認待ちコメント：「{{entryTitle}}」",
        "{{author}} が「{{entryTitle}}」に承認待ちのコメントを投稿しました：\n\n{{content}}\n\n管理画面で確認：{{adminUrl}}\n記事リンク：{{url}}\n時刻：{{timestamp}}",
      ],
    },
    variables: REPLY_COMMENT_VARIABLES,
    extractOpts: { pending: true },
    sample: {
      ...SAMPLE_BASE,
      isReply: false,
      comment: {
        id: 3,
        authorName: "Charlie",
        authorAvatar: SAMPLE_COMMENT_AVATAR_URL,
        content: "Looking forward to reading more about this topic!",
        status: "pending",
      },
    },
  }),
  defineCommentEvent({
    id: "comment.created",
    audience: "admin",
    meta: {
      en: ["New Comment", "Triggered when a new top-level comment is published"],
      "zh-CN": ["收到新留言", "文章或页面收到新的公开评论时触发"],
      "zh-TW": ["收到新留言", "文章或頁面收到新的公開留言時觸發"],
      ja: ["新規コメント", "記事またはページに新しいコメントが公開されたときに送信"],
    },
    templates: {
      "zh-CN": [
        "[{{siteName}}] 《{{entryTitle}}》收到新留言",
        "{{author}} 在《{{entryTitle}}》留下了新评论：\n\n{{content}}\n\n查看评论：{{url}}\n后台管理：{{adminUrl}}\n时间：{{timestamp}}",
      ],
      "zh-TW": [
        "[{{siteName}}] 《{{entryTitle}}》收到新留言",
        "{{author}} 在《{{entryTitle}}》留下了新留言：\n\n{{content}}\n\n查看留言：{{url}}\n後台管理：{{adminUrl}}\n時間：{{timestamp}}",
      ],
      en: [
        '[{{siteName}}] New comment on "{{entryTitle}}"',
        '{{author}} left a new comment on "{{entryTitle}}":\n\n{{content}}\n\nView comment: {{url}}\nManage in admin: {{adminUrl}}\nTime: {{timestamp}}',
      ],
      ja: [
        "[{{siteName}}] 「{{entryTitle}}」に新しいコメント",
        "{{author}} が「{{entryTitle}}」に新しいコメントを投稿しました：\n\n{{content}}\n\nコメントを見る：{{url}}\n管理画面：{{adminUrl}}\n時刻：{{timestamp}}",
      ],
    },
    variables: BASE_COMMENT_VARIABLES,
    extractOpts: { pending: false },
    sample: {
      ...SAMPLE_BASE,
      isReply: false,
      comment: {
        id: 1,
        authorName: "Alice",
        authorAvatar: SAMPLE_COMMENT_AVATAR_URL,
        content: "Great article! Thanks for sharing.",
        status: "approved",
      },
    },
  }),
  defineCommentEvent({
    id: "comment.replied",
    audience: "admin",
    meta: {
      en: ["Comment Replied", "Triggered when an approved reply is posted to an existing comment"],
      "zh-CN": ["评论收到新回复", "已有评论收到新的公开回复时触发"],
      "zh-TW": ["留言收到新回覆", "既有留言收到新的公開回覆時觸發"],
      ja: ["コメントへの新着返信", "既存のコメントに新しい返信が公開されたときに送信"],
    },
    templates: {
      "zh-CN": [
        "[{{siteName}}] 《{{entryTitle}}》收到新回复",
        "{{author}} 回复了 {{parentAuthor}} 在《{{entryTitle}}》下的评论：\n\n{{content}}\n\n查看回复：{{url}}\n后台管理：{{adminUrl}}\n时间：{{timestamp}}",
      ],
      "zh-TW": [
        "[{{siteName}}] 《{{entryTitle}}》收到新回覆",
        "{{author}} 回覆了 {{parentAuthor}} 在《{{entryTitle}}》下的留言：\n\n{{content}}\n\n查看回覆：{{url}}\n後台管理：{{adminUrl}}\n時間：{{timestamp}}",
      ],
      en: [
        '[{{siteName}}] New reply on "{{entryTitle}}"',
        '{{author}} replied to {{parentAuthor}} on "{{entryTitle}}":\n\n{{content}}\n\nView reply: {{url}}\nManage in admin: {{adminUrl}}\nTime: {{timestamp}}',
      ],
      ja: [
        "[{{siteName}}] 「{{entryTitle}}」に新しい返信",
        "{{author}} が「{{entryTitle}}」で {{parentAuthor}} のコメントに返信しました：\n\n{{content}}\n\n返信を見る：{{url}}\n管理画面：{{adminUrl}}\n時刻：{{timestamp}}",
      ],
    },
    variables: REPLY_COMMENT_VARIABLES,
    extractOpts: { pending: false, isReply: true },
    sample: {
      ...SAMPLE_BASE,
      isReply: true,
      parentAuthor: "Alice",
      parentContent: "Great article! Thanks for sharing.",
      comment: {
        id: 2,
        parentId: 1,
        authorName: "Bob",
        authorAvatar: SAMPLE_COMMENT_AVATAR_URL,
        content: "I agree with this point!",
        status: "approved",
      },
    },
  }),
];

export const COMMENT_NOTIFICATION_EVENTS: readonly NotificationEventDefinition[] = [
  ...ADMIN_COMMENT_NOTIFICATION_EVENTS,
  ...READER_COMMENT_NOTIFICATION_EVENTS,
];
