import type { SupportedLocale } from "@openrin/contracts";
import type {
  NotificationEventDefinition,
  NotificationEventTemplate,
} from "@openrin/plugin-kernel/server";

const ENTRY_PUBLISHED_TEMPLATES: Record<SupportedLocale, NotificationEventTemplate> = {
  "zh-CN": {
    subject: "[{{siteName}}] 新文章发布：《{{title}}》",
    body: "站点发布了新内容《{{title}}》：\n\n阅读全文：{{url}}\n发布时间：{{timestamp}}",
  },
  "zh-TW": {
    subject: "[{{siteName}}] 新文章發佈：《{{title}}》",
    body: "站點發佈了新內容《{{title}}》：\n\n閱讀全文：{{url}}\n發佈時間：{{timestamp}}",
  },
  en: {
    subject: "[{{siteName}}] New post published: {{title}}",
    body: "A new post has been published: {{title}}\n\nRead it at: {{url}}\nPublished at: {{timestamp}}",
  },
  ja: {
    subject: "[{{siteName}}] 新しい記事を公開しました：「{{title}}」",
    body: "新しい記事「{{title}}」が公開されました：\n\n記事を読む：{{url}}\n公開時刻：{{timestamp}}",
  },
};

export const ENTRY_NOTIFICATION_EVENTS: readonly NotificationEventDefinition[] = [
  {
    id: "entry.published",
    name: "Entry Published",
    description: "Triggered when a post or page is published",
    optInOnly: true,
    audience: "admin",
    i18n: {
      en: { name: "Entry Published", description: "Triggered when a post or page is published" },
      "zh-CN": { name: "文章发布", description: "发布新文章或页面时触发" },
      "zh-TW": { name: "文章發佈", description: "發佈新文章或頁面時觸發" },
      ja: { name: "記事公開", description: "記事またはページが公開されたときに送信" },
    },
    variables: ["siteName", "title", "entrySlug", "entryType", "url", "timestamp"],
    defaultTemplate: ENTRY_PUBLISHED_TEMPLATES.en,
    defaultTemplates: ENTRY_PUBLISHED_TEMPLATES,
    extractVars(payload, { siteOrigin }) {
      const slug = String(payload.slug ?? "").trim();
      const title = String(payload.title ?? "").trim() || slug;
      const entryType = String(payload.type ?? "post").trim() || "post";
      const origin = siteOrigin.trim().replace(/\/+$/, "");
      const rawPath = typeof payload.path === "string" ? payload.path.trim() : "";
      const path = rawPath.startsWith("/")
        ? rawPath
        : slug
          ? entryType === "page"
            ? `/${slug}`
            : `/post/${slug}`
          : "";
      const url = path ? (origin ? `${origin}${path}` : path) : origin;

      return {
        title,
        entrySlug: slug,
        entryType,
        url,
      };
    },
    samplePayload: {
      entryId: 1,
      slug: "hello-rin",
      title: "Hello Rin",
      type: "post",
      status: "published",
    },
  },
];
