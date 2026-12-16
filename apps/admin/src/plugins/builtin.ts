import type { ReconcilePluginEntry } from "@openrin/plugin-kernel";
import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import AiSummaryAction from "./ai-summary/AiSummaryAction.vue";
import { AnalyticsInsightsPanel } from "./analytics-insights/index.ts";

export const BUILTIN_ADMIN_PLUGINS: readonly ReconcilePluginEntry[] = [
  {
    id: "comments",
    load: async () =>
      defineAdminPlugin({
        id: "comments",
        inject: ["admin"],
        apply(ctx) {
          const admin = ctx.require("admin");
          ctx.onDispose(
            admin.addNavItem({
              id: "comments",
              to: "/comments",
              labelKey: "admin.comments",
              icon: "message-square",
              adminOnly: true,
              featureId: "comments",
              order: 30,
            }),
          );
          ctx.onDispose(
            admin.addRoute({
              name: "comments",
              path: "comments",
              component: () => import("../pages/CommentsPage.vue"),
              meta: {
                titleKey: "admin.comments",
                featureId: "comments",
                adminOnly: true,
                skeleton: "list",
              },
            }),
          );
        },
      }),
  },
  {
    id: "moments",
    load: async () =>
      defineAdminPlugin({
        id: "moments",
        inject: ["admin"],
        apply(ctx) {
          const admin = ctx.require("admin");
          ctx.onDispose(
            admin.addNavItem({
              id: "moments",
              to: "/moments",
              labelKey: "admin.moments",
              icon: "sparkles",
              featureId: "moments",
              order: 20,
            }),
          );
          ctx.onDispose(
            admin.addRoute({
              name: "moments",
              path: "moments",
              component: () => import("../pages/MomentsPage.vue"),
              meta: {
                titleKey: "admin.moments",
                featureId: "moments",
                skeleton: "list",
              },
            }),
          );
        },
      }),
  },
  {
    id: "friends",
    load: async () =>
      defineAdminPlugin({
        id: "friends",
        inject: ["admin"],
        apply(ctx) {
          const admin = ctx.require("admin");
          ctx.onDispose(
            admin.addNavItem({
              id: "friends",
              to: "/friends",
              labelKey: "admin.friends",
              icon: "heart-handshake",
              adminOnly: true,
              featureId: "friends",
              order: 40,
            }),
          );
          ctx.onDispose(
            admin.addRoute({
              name: "friends",
              path: "friends",
              component: () => import("../pages/FriendsPage.vue"),
              meta: {
                titleKey: "admin.friends",
                featureId: "friends",
                adminOnly: true,
                skeleton: "grid",
              },
            }),
          );
        },
      }),
  },
  {
    id: "importer",
    load: async () =>
      defineAdminPlugin({
        id: "importer",
        inject: ["admin"],
        apply(ctx) {
          const admin = ctx.require("admin");
          ctx.onDispose(
            admin.addNavItem({
              id: "importer",
              to: "/importer",
              labelKey: "admin.importer",
              icon: "upload",
              adminOnly: true,
              featureId: "importer",
              order: 60,
            }),
          );
          ctx.onDispose(
            admin.addRoute({
              name: "importer",
              path: "importer",
              component: () => import("../pages/ImporterPage.vue"),
              meta: {
                titleKey: "admin.importer",
                featureId: "importer",
                adminOnly: true,
                skeleton: "form",
              },
            }),
          );
        },
      }),
  },
  {
    id: "analytics-insights",
    load: async () =>
      defineAdminPlugin({
        id: "analytics-insights",
        inject: ["admin"],
        apply(ctx) {
          const admin = ctx.require("admin");
          ctx.onDispose(
            admin.addSlot("dashboard:widgets", {
              id: "analytics-insights:panel",
              component: AnalyticsInsightsPanel,
              order: 10,
            }),
          );
        },
      }),
  },
  {
    id: "ai-summary",
    load: async () =>
      defineAdminPlugin({
        id: "ai-summary",
        inject: ["admin"],
        apply(ctx) {
          const admin = ctx.require("admin");
          ctx.onDispose(
            admin.addSlot("editor:actions", {
              id: "ai-summary:action",
              component: AiSummaryAction,
              order: 20,
            }),
          );
        },
      }),
  },
  {
    id: "tags",
    load: async () =>
      defineAdminPlugin({
        id: "tags",
        apply() {},
      }),
  },
  {
    id: "search",
    load: async () =>
      defineAdminPlugin({
        id: "search",
        apply() {},
      }),
  },
  {
    id: "analytics",
    load: async () =>
      defineAdminPlugin({
        id: "analytics",
        apply() {},
      }),
  },
  {
    id: "mcp",
    load: async () =>
      defineAdminPlugin({
        id: "mcp",
        apply() {},
      }),
  },
];
