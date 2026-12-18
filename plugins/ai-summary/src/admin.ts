import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import AiSummaryAction from "./admin/AiSummaryAction.vue";

export default defineAdminPlugin({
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
});
