# Admin UI Extensions (`adminEntry`)

Feature modules can inject global overlays, status badges, or dedicated management routes into the Rin Admin SPA (Vue 3) by declaring `adminEntry` in `rin-plugin.json`. During `bun run build`, `scripts/lib/plugins.ts` collects every module's `adminEntry` into `apps/admin/src/generated/plugins.ts` and invokes `install(ctx)` on app startup.

---

## Declaring `adminEntry`

Add `adminEntry` to `rin-plugin.json`:

```json
{
  "id": "demo-mode",
  "kind": "module",
  "name": "Demo Mode",
  "entry": "./src/index.ts",
  "adminEntry": "./src/admin.ts",
  "defaultEnabled": true
}
```

> **Tip**: External plugin repositories typically do not run their own Vue SFC compiler. Authoring your Admin entry in TypeScript using Vue 3's `defineComponent` + `h()` lets Rin's Vite build bundle it with zero extra configuration.

---

## `RinAdminPlugin` & `RinAdminPluginContext`

```ts
import type { App, Component, Ref } from "vue";
import type { Router } from "vue-router";

export interface RinAdminPluginContext {
  app: App;
  router: Router;
  locale: Readonly<Ref<string>>;
  addRootComponent: (component: Component) => void;
}

export interface RinAdminPlugin {
  id: string;
  install: (ctx: RinAdminPluginContext) => void;
}
```

| Property / Method | Type | Description |
| :--- | :--- | :--- |
| `ctx.app` | `App` | Vue 3 application instance |
| `ctx.router` | `Router` | `vue-router` instance for `addRoute(...)` or inspecting `currentRoute` |
| `ctx.locale` | `Readonly<Ref<string>>` | Reactive Admin locale (e.g. `"zh-CN"`, `"en"`) |
| `ctx.addRootComponent(comp)` | `(Component) => void` | Mounts a persistent component at the root of `App.vue` |

---

## Practical Examples

### 1. Persistent Root Overlay (Modeled on `openRin/plugin-demo-mode`)

```ts
// src/admin.ts
import { RinBadge, RinButton, RinCard, RinColumn, RinRow, toast } from "@openrin/ui";
import { Info, LogIn } from "lucide-vue-next";
import { computed, defineComponent, h, ref } from "vue";
import type { RinAdminPluginContext } from "@openrin/admin";

function createDemoOverlay(ctx: RinAdminPluginContext) {
  return defineComponent({
    name: "DemoModeOverlay",
    setup() {
      const signingIn = ref(false);
      const isLoginRoute = computed(() => ctx.router.currentRoute.value.path === "/login");
      const isZh = computed(() => ctx.locale.value.toLowerCase().startsWith("zh"));

      async function handleQuickSignIn() {
        signingIn.value = true;
        try {
          const res = await fetch("/api/v1/auth/login", {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username: "demo", password: "demo1234" }),
          });
          if (!res.ok) throw new Error("Login failed");
          await ctx.router.replace("/");
        } catch {
          toast.error(isZh.value ? "登录失败" : "Sign-in failed");
        } finally {
          signingIn.value = false;
        }
      }

      return () => {
        if (isLoginRoute.value) {
          return h("div", { style: "position: fixed; right: 1rem; bottom: 1rem; z-index: 40; width: 320px;" }, [
            h(RinCard, { padding: "md" }, {
              default: () => h(RinColumn, { gap: 3 }, {
                default: () => [
                  h(RinRow, { gap: 2, align: "center" }, {
                    default: () => [h(Info, { size: 15 }), h(RinBadge, { tone: "accent" }, { default: () => (isZh.value ? "演示模式" : "Demo Mode") })],
                  }),
                  h(RinButton, { variant: "primary", size: "sm", disabled: signingIn.value, onClick: handleQuickSignIn }, {
                    default: () => [h(LogIn, { size: 14 }), h("span", isZh.value ? "一键登录" : "One-Click Sign In")],
                  }),
                ],
              }),
            }),
          ]);
        }

        return h("div", { style: "position: fixed; right: 1rem; bottom: 1rem; z-index: 35; pointer-events: none;" }, [
          h(RinBadge, { tone: "accent" }, { default: () => (isZh.value ? "演示模式" : "Demo Mode") }),
        ]);
      };
    },
  });
}

export default {
  id: "demo-mode",
  install(ctx: RinAdminPluginContext) {
    ctx.addRootComponent(createDemoOverlay(ctx));
  },
};
```

### 2. Adding a Custom Admin Route

```ts
export default {
  id: "guestbook",
  install(ctx: RinAdminPluginContext) {
    ctx.router.addRoute({
      path: "/plugins/guestbook",
      name: "plugin-guestbook",
      meta: { requiresAuth: true, featureId: "guestbook" },
      component: createGuestbookAdminPage(ctx),
    });
  },
};
```

- Setting `meta: { requiresAuth: true, featureId: "guestbook" }` automatically enforces login and redirects if the module is disabled.
- Always pass `credentials: "include"` when calling `/api/v1/plugins/<id>/*` endpoints from the Admin SPA.

---

## UI & Icon Guidelines

- **Use `@openrin/ui` primitives**: `RinButton`, `RinCard`, `RinBadge`, `RinRow`, `RinColumn`, `RinDialog`, `RinSelect`, `RinCheckbox`, `toast`, and `confirmDialog` automatically inherit light/dark mode tokens.
- **Use `lucide-vue-next`**: Pass `size` (`{ size: 14 }`) rather than raw `<svg>` markup.
- **Safe Layering**: Keep root overlays at `z-index: 35-40` with `pointer-events: none` on passive containers so dialogs and toasts remain unobstructed.
