# Admin UI Extensions

Choose the extension approach that fits your UI complexity. Both automatically remove navigation items, routes, and slots when disabled (redirecting away from active disabled pages to `/`):

| Approach | Best For | Entrypoint |
| :--- | :--- | :--- |
| **Declarative Resource (`resources.register`)** | Standard D1 table CRUD, search, filters, and forms with zero Vue boilerplate | Server `src/server.ts` (`@openrin/edge-core/resources`) |
| **Custom Vue Extension (`defineAdminPlugin`)** | Tailored workflows, dialogs, settings sections, or dashboard widgets | Manifest top-level `admin: "./src/admin.ts"` |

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

    ctx.onDispose(admin.addLocaleLoader(async (locale) => {
      if (locale === "zh-CN") return { "guestbook.title": "留言板" };
      return { "guestbook.title": "Guestbook" };
    }));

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

## Translations: `addMessages` vs `addLocaleLoader`

- **`admin.addMessages(locale, messages)`**: Synchronously registers a dictionary for one locale (accepts flat dot-keys like `{ "plugin.mailbox.nav": "Mailbox" }` or nested objects).
- **`admin.addLocaleLoader(loader)`** (recommended): Lazily loads only the active locale on demand (`(locale) => Promise<Record<string, unknown> | void>`), keeping the initial Admin bundle small.

## Available Slots

| Slot | Location & Purpose |
| :--- | :--- |
| `dashboard:widgets` | Dashboard cards (e.g. `analytics` overview widget) |
| `editor:header-actions` | Entry editor header actions (e.g. `revisions` trigger button) |
| `editor:toolbar` / `editor:sidebar` / `editor:actions` / `editor:meta` | Entry editor toolbar, sidebar, action buttons (e.g. `ai-summary`), and settings metadata |
| `settings:sections` | Settings page sections; use `ensureSettingsSection(form, id, defaults)` to read/write `sections.<id>` |
| `settings:tabs` | Dedicated Settings page tabs |
| `header:actions` | Admin topbar actions |
| `shell:notices` | Global top banner area (e.g. pending migrations) |
| `sidebar:footer` | Sidebar footer (e.g. signed-in user summary & profile trigger) |
| `root:overlay` | Global overlay components (e.g. bottom-right cache rebuild prompt) |

## Layout Flags & Kernel Events

- **`admin.addRoute(route)` layout flags**: `meta.wide: true` removes max-width constraints; `meta.flush: true` removes padding and creates a full-height flex workspace (ideal for three-column layouts).
- **`admin.addRootRoute(route)`**: Registers a top-level route outside the Admin sidebar shell (used by login and setup wizards).
- **`ctx.on("admin:refresh-notices", ...)`**: Subscribes to global system notice refreshes (trigger via `getAdminPluginHost().kernel.events.parallel("admin:refresh-notices", { isAdmin, force })`).
