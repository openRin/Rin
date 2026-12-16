# 管理后台扩展开发指南（v3）

Rin v3 提供两种管理后台扩展方式：

1. **声明式资源（零 Vue 样板，推荐用于 CRUD 数据管理）**：在服务端通过 `resources.register(pluginId, spec)`（`@openrin/edge-core/resources`）声明列、筛选器、表单与批量动作，后台自动通过 `ResourcePage.vue`（`/resources/:pluginId/:resourceId`）渲染管理页面并自动同步侧边栏。
2. **自定义 Vue 扩展（`entries.admin`）**：通过 `defineAdminPlugin` 注册自定义导航菜单、动态路由、插槽组件（Slots）与多语言文案。

无论哪种方式，插件禁用时所有导航、路由与插槽均会按 LIFO 逆序自动卸载，若当前停留在被禁用插件的页面，后台会自动跳转回首页 `/`。

---

## 入口定义（`defineAdminPlugin`）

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
      admin.addMessages("zh-CN", { "guestbook.title": "留言板" }),
    );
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

## 可用插槽（`AdminSlotName`）

- `dashboard:widgets`：仪表盘扩展卡片（如 `analytics-insights`）
- `editor:toolbar` / `editor:sidebar` / `editor:actions`（如 `ai-summary`）/ `editor:meta`：文章编辑器扩展点
- `settings:tabs`：站点设置扩展区块
- `header:actions`：后台顶栏操作区
- `root:overlay`：全局浮层组件
