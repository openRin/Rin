import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { AnalyticsInsightsPanel } from "./admin/index.ts";

export const analyticsInsightsAdminPlugin = defineAdminPlugin({
  id: "analytics-insights",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(
      admin.addSlot("dashboard:widgets", {
        id: "analytics-insights",
        component: AnalyticsInsightsPanel,
        order: 20,
      }),
    );
  },
});

export default analyticsInsightsAdminPlugin;
