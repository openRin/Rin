# 管理后台扩展（`adminEntry`）

功能模块可以通过 `rin-plugin.json` 中的 `adminEntry` 字段向 Rin 管理后台（Vue 3 SPA）注册自定义全局浮层、状态徽章或专属管理路由页面。构建时，`scripts/lib/plugins.ts` 会将所有模块的 `adminEntry` 汇总生成到 `apps/admin/src/generated/plugins.ts`，并在应用启动时调用其 `install(ctx)` 方法。

---

## 声明 `adminEntry`

在 `rin-plugin.json` 中添加 `adminEntry`：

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

> **提示**：外部社区插件仓库通常不包含 Vite `.vue` SFC 编译配置，因此推荐在 `admin.ts` 中使用 Vue 3 的 `defineComponent` + `h()` 渲染函数编写组件，零额外构建配置即可被 Rin 主工程直接打包。

---

## `RinAdminPlugin` 接口与上下文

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

### 上下文能力说明

| 属性 / 方法 | 类型 | 说明 |
| :--- | :--- | :--- |
| `ctx.app` | `App` | Vue 3 应用实例，可用于注册全局指令或 `provide` 依赖 |
| `ctx.router` | `Router` | `vue-router` 实例，支持 `ctx.router.addRoute(...)` 新增后台页面或监听 `currentRoute` |
| `ctx.locale` | `Readonly<Ref<string>>` | 响应式当前后台语言（如 `"zh-CN"`、`"en"`），用于插件文案多语言适配 |
| `ctx.addRootComponent(comp)` | `(Component) => void` | 挂载到 `App.vue` 根节点的持久组件（常用于全局横幅、登录页快捷卡片、右下角状态浮标） |

---

## 实战示例

### 1. 挂载全局 Root 组件（参考 `openRin/plugin-demo-mode`）

下面展示如何在登录页展示一键登录卡片、在已登录后台展示固定角标，并随 `ctx.locale` 自动切换中英文：

```ts
// src/admin.ts
import type { RinAdminPlugin, RinAdminPluginContext } from "@openrin/admin";
import { RinBadge, RinButton, RinCard, RinColumn, RinRow, toast } from "@openrin/ui";
import { Info, LogIn } from "lucide-vue-next";
import { computed, defineComponent, h, onMounted, ref } from "vue";

function createDemoOverlay(ctx: RinAdminPluginContext) {
  return defineComponent({
    name: "DemoModeOverlay",
    setup() {
      const signingIn = ref(false);
      const isLoginRoute = computed(() => ctx.router.currentRoute.value.path === "/login");
      const isZh = computed(() => ctx.locale.value.toLowerCase().startsWith("zh"));

      onMounted(() => {
        // 可在此拉取 GET /api/v1/plugins/demo-mode/info
      });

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

const adminPlugin: RinAdminPlugin = {
  id: "demo-mode",
  install(ctx) {
    ctx.addRootComponent(createDemoOverlay(ctx));
  },
};

export default adminPlugin;
```

### 2. 注册自定义后台页面路由

如果需要独立管理页面，可通过 `ctx.router.addRoute(...)` 注册子路由：

```ts
const adminPlugin: RinAdminPlugin = {
  id: "guestbook",
  install(ctx) {
    ctx.router.addRoute({
      path: "/plugins/guestbook",
      name: "plugin-guestbook",
      meta: { requiresAuth: true, featureId: "guestbook" },
      component: createGuestbookAdminPage(ctx),
    });
  },
};
```

- 设置 `meta: { requiresAuth: true, featureId: "guestbook" }` 后，当模块被禁用或未登录时，后台路由守卫会自动拦截并重定向。
- 调用插件后端接口（`/api/v1/plugins/<id>/*`）时，请带上 `credentials: "include"` 以复用管理员 Cookie 会话。

---

## UI 组件与图标规范

- **使用 `@openrin/ui` 原语**：优先使用 `RinButton`、`RinCard`、`RinBadge`、`RinRow`、`RinColumn`、`RinDialog`、`RinSelect`、`RinCheckbox`、`toast` 与 `confirmDialog`，自动适配后台亮/暗色主题与无 CLS 反馈。
- **使用 `lucide-vue-next` 图标**：传入 `:size="14"` 或 `{ size: 14 }` 属性，禁止手写 `<svg>`。
- **避免覆盖核心交互**：根级浮层请设置合理的 `z-index`（如 `35`–`40`）和 `pointer-events`，不要遮挡 `RinDialog` 或 `RinToaster`。
