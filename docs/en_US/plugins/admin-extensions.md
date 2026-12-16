# Admin Console Extensions Guide (v2)

Feature plugins can extend the Vue 3 Admin SPA via `entries.admin` in `rin-plugin.json`. Registering navigation items, routes, slots, and locale messages with `ctx.onDispose(...)` ensures instant cleanup when disabled (including automatic redirect to `/` if the active route belongs to a disabled plugin).

---

## Entrypoint (`defineAdminPlugin`)

```ts
import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import GuestbookPage from "./GuestbookPage.vue";
import GuestbookWidget from "./GuestbookWidget.vue";

export default defineAdminPlugin({
  id: "guestbook",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");

    ctx.onDispose(
      admin.addMessages("en", { "guestbook.title": "Guestbook" }),
    );

    ctx.onDispose(
      admin.addNavItem({
        id: "guestbook",
        to: "/guestbook",
        labelKey: "guestbook.title",
        icon: "message-square",
        adminOnly: true,
        featureId: "guestbook",
        order: 45,
      }),
    );

    ctx.onDispose(
      admin.addRoute({
        name: "guestbook",
        path: "guestbook",
        component: GuestbookPage,
        meta: { titleKey: "guestbook.title", featureId: "guestbook", adminOnly: true },
      }),
    );

    ctx.onDispose(
      admin.addSlot("dashboard:widgets", {
        id: "guestbook:widget",
        component: GuestbookWidget,
        order: 20,
      }),
    );
  },
});
```

---

## Available Slots (`AdminSlotName`)

- `dashboard:widgets`: Dashboard cards (used by `analytics-insights`)
- `editor:toolbar`, `editor:sidebar`, `editor:actions` (used by `ai-summary`), `editor:meta`: Entry editor extension points
- `settings:tabs`: Settings page extension sections
- `header:actions`: Topbar action buttons
- `root:overlay`: Global root overlay components
