import { chunkArray } from "@openrin/db";
import type { ResourceRuntimeService } from "@openrin/edge-core/resources";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import type { TurnstileService } from "@openrin/plugin-turnstile/src/server.ts";
import { registerMcpToolList } from "@openrin/server/mcp-helpers";
import { FRIENDS_MCP_TOOLS } from "./mcp-tools.ts";
import { FRIENDS_MIGRATIONS } from "./migrations.ts";
import { friendsSettingsSection } from "./settings.ts";

export { FRIENDS_MIGRATIONS };

export const friendsServerPlugin = defineServerPlugin({
  id: "friends",
  name: "Friends",
  description: "Blogroll links, public application flow, and optional Cron health checks",
  defaultEnabled: true,
  ownedTables: ["friends"],
  migrations: FRIENDS_MIGRATIONS,
  inject: { required: ["router", "cron"], optional: ["notifier", "mcp", "turnstile"] },
  apply(ctx) {
    const router = ctx.require("router");
    const cron = ctx.require("cron");

    ctx.onDispose(
      router.lazy("/v1/friends", () =>
        import("./routes.ts").then((m) =>
          m.createPublicFriendsRoutes(
            () => ctx.service("turnstile") as TurnstileService | undefined,
            ctx.emit,
          ),
        ),
      ),
    );
    ctx.onDispose(
      router.lazy("/v1/admin/friends", () =>
        import("./routes.ts").then((m) => m.createAdminFriendsRoutes(ctx.emit)),
      ),
    );

    ctx.onDispose(
      cron.register("friends:health", async ({ db }) => {
        const { checkAllFriendsHealth } = await import("./friends-health.ts");
        await checkAllFriendsHealth(db as unknown as D1Database).catch(() => {});
      }),
    );

    ctx.on("sitemap:urls", (urls) => [
      ...urls,
      { path: "/friends", changefreq: "weekly", priority: 0.5 },
    ]);

    registerMcpToolList(ctx, FRIENDS_MCP_TOOLS);

    ctx.inject(["notifier"], (nCtx) => {
      const notifier = nCtx.require("notifier");
      if (notifier.registerEvent) {
        nCtx.onDispose(
          notifier.registerEvent({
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
          }),
        );
      }
    });

    ctx.on("admin:settings-sections", (sections) => [...sections, friendsSettingsSection]);

    ctx.on("analytics:overview-batch", ({ db, statements, applyResults }) => {
      statements.push(db.prepare("SELECT COUNT(*) AS cnt FROM friends WHERE status = 'pending'"));
      applyResults.push((results, offset) => {
        const row = results[offset]?.results?.[0] as { cnt?: number } | undefined;
        return { pendingFriends: Number(row?.cnt ?? 0) };
      });
    });

    ctx.inject(["resources"], (resCtx) => {
      const resources = resCtx.require("resources") as ResourceRuntimeService;
      resCtx.onDispose(
        resources.register("friends", {
          id: "links",
          label: "Friends",
          icon: "heart-handshake",
          navOrder: 45,
          permission: "site:manage",
          source: {
            kind: "d1-table",
            table: "friends",
            defaultSort: { field: "sort_order", dir: "asc" },
          },
          columns: [
            { key: "name", label: "Name", searchable: true, sortable: true },
            { key: "site_url", label: "URL", type: "url", searchable: true },
            {
              key: "status",
              label: "Status",
              type: "badge",
              badgeTones: { approved: "success", pending: "warning", rejected: "danger" },
            },
            {
              key: "health_status",
              label: "Health",
              type: "badge",
              badgeTones: { ok: "success", unknown: "muted", error: "danger" },
            },
          ],
          filters: [
            {
              key: "status",
              label: "Status",
              options: [
                { label: "Approved", value: "approved" },
                { label: "Pending", value: "pending" },
                { label: "Rejected", value: "rejected" },
              ],
            },
          ],
          form: {
            fields: [
              { key: "name", label: "Name", type: "string", required: true },
              { key: "description", label: "Description", type: "textarea" },
              { key: "avatar_url", label: "Avatar URL", type: "url", required: true },
              { key: "site_url", label: "Site URL", type: "url", required: true },
              { key: "rss_url", label: "RSS URL", type: "url" },
              {
                key: "status",
                label: "Status",
                type: "select",
                defaultValue: "approved",
                options: [
                  { label: "Approved", value: "approved" },
                  { label: "Pending", value: "pending" },
                  { label: "Rejected", value: "rejected" },
                ],
              },
              { key: "sort_order", label: "Sort Order", type: "number", defaultValue: 0 },
            ],
          },
          actions: [
            {
              id: "approve",
              label: "Approve",
              scope: "both",
              invalidateTags: ["friends:list"],
              async handler({ ids, db }) {
                if (ids.length === 0) return { updated: 0 };
                for (const chunk of chunkArray(ids, 80)) {
                  const placeholders = chunk.map(() => "?").join(", ");
                  await db.exec(
                    `UPDATE friends SET status = 'approved' WHERE id IN (${placeholders})`,
                    chunk,
                  );
                }
                return { updated: ids.length };
              },
            },
            {
              id: "reject",
              label: "Reject",
              scope: "both",
              tone: "danger",
              invalidateTags: ["friends:list"],
              async handler({ ids, db }) {
                if (ids.length === 0) return { updated: 0 };
                for (const chunk of chunkArray(ids, 80)) {
                  const placeholders = chunk.map(() => "?").join(", ");
                  await db.exec(
                    `UPDATE friends SET status = 'rejected' WHERE id IN (${placeholders})`,
                    chunk,
                  );
                }
                return { updated: ids.length };
              },
            },
          ],
          invalidateTags: ["friends:list"],
        }),
      );
    });
  },
});

export default friendsServerPlugin;
