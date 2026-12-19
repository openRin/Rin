import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { defineAsyncComponent } from "vue";
import { loadRevisionsAdminLocale } from "./i18n/admin-async.ts";

const RevisionsTrigger = defineAsyncComponent(() => import("./admin/RevisionsTrigger.vue"));

export const revisionsAdminPlugin = defineAdminPlugin({
  id: "revisions",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(admin.addLocaleLoader(loadRevisionsAdminLocale));
    ctx.onDispose(
      admin.addSlot("editor:header-actions", {
        id: "revisions:trigger",
        component: RevisionsTrigger,
        order: 30,
      }),
    );
  },
});

export default revisionsAdminPlugin;
