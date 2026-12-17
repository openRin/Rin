import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import TurnstileSettingsSection from "./TurnstileSettingsSection.vue";

export const turnstileAdminPlugin = defineAdminPlugin({
  id: "turnstile",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(
      admin.addSlot("settings:sections", {
        id: "turnstile-settings",
        component: TurnstileSettingsSection,
        order: 50,
      }),
    );
  },
});

export default turnstileAdminPlugin;
