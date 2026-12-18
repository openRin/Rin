import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { BarChart3 } from "lucide-vue-next";
import { loadAnalyticsInsightsAdminLocale } from "./i18n/admin-async.ts";

export const analyticsInsightsAdminPlugin = defineAdminPlugin({
  id: "analytics-insights",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(admin.addLocaleLoader(loadAnalyticsInsightsAdminLocale));
    ctx.onDispose(
      admin.addRoute({
        path: "/insights",
        name: "insights",
        component: () => import("./admin/AnalyticsInsightsPage.vue"),
        meta: {
          titleKey: "admin.insights",
          adminOnly: true,
          skeleton: "dashboard",
          featureId: "analytics-insights",
        },
      }),
    );
    ctx.onDispose(
      admin.addNavItem({
        id: "insights",
        labelKey: "admin.insights",
        to: "/insights",
        icon: BarChart3,
        section: "content",
        adminOnly: true,
        featureId: "analytics-insights",
        order: 5,
      }),
    );
  },
});

export default analyticsInsightsAdminPlugin;
