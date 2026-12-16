# Admin Console Extensions Guide (v3)

Rin v3 offers two ways to extend the Admin Console:

1. **Declarative Resources (Zero Vue boilerplate, recommended for CRUD tables)**: Call `resources.register(pluginId, spec)` (`@openrin/edge-core/resources`) on the server to declare columns, filters, forms, and row/batch actions; Admin SPA renders `/resources/:pluginId/:resourceId` via `ResourcePage.vue` automatically.
2. **Custom Vue Extensions (`entries.admin`)**: Use `defineAdminPlugin` to register custom navigation items, dynamic routes, slots, and locale messages.

In both modes, disabling a plugin automatically disposes its nav items, routes, and slots (redirecting active disabled routes to `/`).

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
