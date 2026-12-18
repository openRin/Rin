import "@openrin/blog-core/events";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import type { TurnstileService } from "@openrin/plugin-turnstile/server";
import { registerMcpToolList } from "@openrin/server/mcp-helpers";
import { COMMENTS_MIGRATIONS } from "./migrations.ts";
import { COMMENTS_MCP_TOOLS } from "./server/mcp-tools.ts";
import { commentsSettingsSection } from "./server/settings.ts";

export { COMMENTS_MIGRATIONS };

export const commentsServerPlugin = defineServerPlugin({
  id: "comments",
  name: "Comments",
  description: "Guest and member discussions with moderation and notifications",
  defaultEnabled: true,
  ownedTables: ["comments"],
  migrations: COMMENTS_MIGRATIONS,
  inject: { required: ["router"], optional: ["notifier", "mcp", "turnstile"] },
  apply(ctx) {
    const router = ctx.require("router");

    ctx.onDispose(
      router.lazy("/v1/comments", () =>
        import("./server/routes-public.ts").then((m) =>
          m.createPublicCommentsRoutes(
            () => ctx.service("turnstile") as TurnstileService | undefined,
            ctx.emit,
          ),
        ),
      ),
    );
    ctx.onDispose(
      router.lazy("/v1/admin/comments", () =>
        import("./server/routes-admin.ts").then((m) => m.createAdminCommentsRoutes(ctx.emit)),
      ),
    );

    registerMcpToolList(ctx, COMMENTS_MCP_TOOLS);

    ctx.inject(["notifier"], (nCtx) => {
      const notifier = nCtx.require("notifier");
      if (notifier.registerEvent) {
        nCtx.onDispose(
          notifier.registerEvent({
            id: "comment.created",
            name: "New Comment",
            description: "Triggered when a reader submits a new comment",
            i18n: {
              "zh-CN": { name: "收到新评论", description: "读者发表新评论时触发" },
              "zh-TW": { name: "收到新留言", description: "讀者發表新留言時觸發" },
              ja: { name: "新規コメント", description: "読者が新しいコメントを投稿したときに送信" },
            },
            variables: ["siteName", "author", "content", "entrySlug", "status", "url"],
            defaultTemplate: {
              subject: "[{{siteName}}] New comment by {{author}}",
              body: "{{author}} left a comment ({{status}}):\n\n{{content}}\n\nView: {{url}}",
            },
            extractVars(payload, { siteOrigin }) {
              const comment = (payload.comment as Record<string, unknown> | undefined) ?? {};
              const slug = String(payload.entrySlug ?? "");
              return {
                author: String(comment.authorName ?? ""),
                content: String(comment.content ?? ""),
                status: String(comment.status ?? ""),
                entrySlug: slug,
                url: slug ? `${siteOrigin}/post/${slug}` : siteOrigin,
              };
            },
            samplePayload: {
              entrySlug: "hello-rin",
              comment: {
                id: 1,
                authorName: "Alice",
                content: "Great article! Thanks for sharing.",
                status: "approved",
              },
            },
          }),
        );
        nCtx.onDispose(
          notifier.registerEvent({
            id: "comment.replied",
            name: "Comment Replied",
            description: "Triggered when a reader replies to an existing comment",
            i18n: {
              "zh-CN": { name: "评论收到回复", description: "有读者回复已有评论时触发" },
              "zh-TW": { name: "留言收到回覆", description: "有讀者回覆既有留言時觸發" },
              ja: {
                name: "コメントへの返信",
                description: "既存のコメントに返信があったときに送信",
              },
            },
            variables: ["siteName", "author", "content", "entrySlug", "status", "url"],
            defaultTemplate: {
              subject: "[{{siteName}}] New reply by {{author}}",
              body: "{{author}} replied to a comment:\n\n{{content}}\n\nView: {{url}}",
            },
            extractVars(payload, { siteOrigin }) {
              const comment = (payload.comment as Record<string, unknown> | undefined) ?? {};
              const slug = String(payload.entrySlug ?? "");
              return {
                author: String(comment.authorName ?? ""),
                content: String(comment.content ?? ""),
                status: String(comment.status ?? ""),
                entrySlug: slug,
                url: slug ? `${siteOrigin}/post/${slug}` : siteOrigin,
              };
            },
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
          }),
        );
      }
    });

    ctx.on("admin:settings-sections", (sections) => [...sections, commentsSettingsSection]);

    ctx.on("analytics:overview-batch", ({ db, statements, applyResults }) => {
      statements.push(db.prepare("SELECT COUNT(*) AS cnt FROM comments WHERE status = 'pending'"));
      applyResults.push((results, offset) => {
        const row = results[offset]?.results?.[0] as { cnt?: number } | undefined;
        return { pendingComments: Number(row?.cnt ?? 0) };
      });
    });
  },
});

export default commentsServerPlugin;
