import { chunkArray } from "@openrin/db";
import type { ResourceRuntimeService } from "@openrin/edge-core/resources";
import { defineServerPlugin, type PluginMigration } from "@openrin/plugin-kernel/server";
import { getPluginMcpTools, type McpToolContext } from "@openrin/server/mcp-tools";

export const FRIENDS_MIGRATIONS: readonly PluginMigration[] = [
  {
    name: "0001_init_friends.sql",
    ownedTables: ["friends"],
    sql: `CREATE TABLE IF NOT EXISTS friends (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  name TEXT NOT NULL,
  description TEXT DEFAULT '' NOT NULL,
  avatar_url TEXT NOT NULL,
  site_url TEXT NOT NULL,
  rss_url TEXT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  status TEXT DEFAULT 'pending' NOT NULL,
  health_status TEXT DEFAULT 'unknown' NOT NULL,
  last_checked_at TEXT,
  sort_order INTEGER DEFAULT 0 NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE INDEX IF NOT EXISTS friends_status_sort_idx ON friends (status, sort_order);`,
  },
];

export const friendsServerPlugin = defineServerPlugin({
  id: "friends",
  name: "Friends",
  description: "Blogroll links, public application flow, and optional Cron health checks",
  defaultEnabled: true,
  ownedTables: ["friends"],
  migrations: FRIENDS_MIGRATIONS,
  inject: { required: ["router", "cron"], optional: ["notifier", "mcp"] },
  apply(ctx) {
    const router = ctx.require("router");
    const cron = ctx.require("cron");

    ctx.onDispose(
      router.lazy("/v1/friends", () =>
        import("./routes.ts").then((m) => m.createPublicFriendsRoutes()),
      ),
    );
    ctx.onDispose(
      router.lazy("/v1/admin/friends", () =>
        import("./routes.ts").then((m) => m.createAdminFriendsRoutes()),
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

    ctx.inject(["mcp"], (mcpCtx) => {
      const mcp = mcpCtx.require("mcp");
      for (const tool of getPluginMcpTools("friends")) {
        mcpCtx.onDispose(
          mcp.registerTool({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
            mutating: tool.mutating,
            anyPermissions: tool.anyPermissions,
            execute: (args, execCtx) =>
              tool.execute(args, {
                ...execCtx,
                db: execCtx.rawDb as unknown as McpToolContext["db"],
                rawDb: execCtx.rawDb as unknown as D1Database,
              }),
          }),
        );
      }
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
