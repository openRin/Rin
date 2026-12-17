import type { NotificationEventDefinition } from "@openrin/plugin-kernel/server";

export const BUILTIN_NOTIFICATION_EVENTS: readonly NotificationEventDefinition[] = [
  {
    id: "comment.created",
    name: "New Comment",
    description: "Triggered when a reader submits a new comment",
    i18n: {
      "zh-CN": { name: "收到新评论", description: "读者发表新评论时触发" },
      "zh-TW": { name: "收到新留言", description: "讀者發表新留言時觸發" },
      ja: { name: "新規コメント", description: "読者が新しいコメントを投稿したときに送信" },
    },
    variables: ["siteName", "author", "content", "entrySlug", "status", "url"],
    samplePayload: {
      entrySlug: "hello-rin",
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
    description: "Triggered when a reader replies to an existing comment",
    i18n: {
      "zh-CN": { name: "评论收到回复", description: "有读者回复已有评论时触发" },
      "zh-TW": { name: "留言收到回覆", description: "有讀者回覆既有留言時觸發" },
      ja: { name: "コメントへの返信", description: "既存のコメントに返信があったときに送信" },
    },
    variables: ["siteName", "author", "content", "entrySlug", "status", "url"],
    samplePayload: {
      entrySlug: "hello-rin",
      comment: {
        id: 2,
        parentId: 1,
        authorName: "Bob",
        content: "I agree with this point!",
        status: "approved",
      },
    },
  },
  {
    id: "friend.applied",
    name: "Friend Link Application",
    description: "Triggered when someone submits a friend link application",
    i18n: {
      "zh-CN": { name: "收到友链申请", description: "有人提交友情链接申请时触发" },
      "zh-TW": { name: "收到友鏈申請", description: "有人提交友情連結申請時觸發" },
      ja: { name: "相互リンク申請", description: "リンク申請が送信されたときに送信" },
    },
    variables: ["siteName", "title", "author", "content", "url", "status"],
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
  {
    id: "entry.published",
    name: "Entry Published",
    description: "Triggered when a post or page is published",
    i18n: {
      "zh-CN": { name: "文章发布", description: "发布新文章或页面时触发" },
      "zh-TW": { name: "文章發佈", description: "發佈新文章或頁面時觸發" },
      ja: { name: "記事公開", description: "記事またはページが公開されたときに送信" },
    },
    variables: ["siteName", "title", "entrySlug", "url"],
    samplePayload: {
      entryId: 1,
      slug: "hello-rin",
      title: "Hello Rin",
      type: "post",
      status: "published",
    },
  },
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
