# Admin UI Extensions

There are two ways to extend the Rin Admin Console:

1. Declarative resources (recommended for CRUD tables): Call `resources.register(pluginId, spec)` (`@openrin/edge-core/resources`) on the server to declare columns, filters, forms, and actions. Admin automatically renders `/resources/:pluginId/:resourceId` and adds it to the sidebar with no Vue boilerplate.
2. Custom Vue extensions (`entries.admin`): Use `defineAdminPlugin` to register custom navigation items, routes, slot widgets, and translations when you need a tailored UI.

In both cases, disabling a plugin removes its navigation items, routes, and slots automatically, redirecting away if you are currently viewing one of its pages.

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

## Available Slots

- `dashboard:widgets`: Dashboard cards (used by `analytics-insights`)
- `editor:toolbar`, `editor:sidebar`, `editor:actions` (used by `ai-summary`), `editor:meta`: Entry editor extension points
- `settings:sections`: Settings page extension cards. Read and mutate your plugin's `sections.<id>` object reactively with `ensureSettingsSection(form, id, defaults)` from `@openrin/admin-runtime / @openrin/admin-ui`.
- `settings:tabs`: Settings page tab panels
- `header:actions`: Topbar action buttons
- `shell:notices`: Global top banner area (such as pending migrations)
- `sidebar:footer`: Sidebar footer area (such as current user summary and profile trigger)
- `root:overlay`: Global overlay components (such as the bottom-right static cache refresh prompt)

## Kernel Events & Extension Helpers

- `admin.addMessages(locale, messages)`: Accepts both flat dot-keys (`{ "plugin.mailbox.nav": "Mailbox" }`) and nested objects (`{ plugin: { mailbox: { nav: "Mailbox" } } }`).
- `admin.addRoute(route)` `meta` layout flags: `wide: true` removes the default max-width constraint, and `flush: true` also removes main padding and turns the container into a full-height flex viewport (ideal for three-column workspaces).
- `admin.addRootRoute(route)`: Register a top-level route outside the admin sidebar shell (used by login and setup wizards).
- `ctx.on("admin:refresh-notices", ...)`: Subscribe to global admin system notice refreshes (or trigger them via `getAdminPluginHost().kernel.events.parallel("admin:refresh-notices", { isAdmin, force })`).
