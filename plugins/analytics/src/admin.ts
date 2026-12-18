import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import AnalyticsOverviewWidget from "./admin/AnalyticsOverviewWidget.vue";
import { loadAnalyticsAdminLocale } from "./i18n/admin-async.ts";

export default defineAdminPlugin({
  id: "analytics",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(admin.addLocaleLoader(loadAnalyticsAdminLocale));
    ctx.onDispose(
      admin.addSlot("dashboard:widgets", {
        id: "analytics:overview",
        component: AnalyticsOverviewWidget,
        order: 5,
      }),
    );
  },
});
