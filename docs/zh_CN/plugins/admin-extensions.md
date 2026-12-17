# 管理后台扩展指南

扩展 Rin 管理后台有两种方式：

1. 声明式资源（推荐用于数据列表管理）：在服务端调用 `resources.register(pluginId, spec)`（来自 `@openrin/edge-core/resources`），声明字段、筛选项、表单和操作，管理后台会自动渲染出 `/resources/:pluginId/:resourceId` 页面并添加到侧边栏，不需要手写 Vue 页面。
2. 自定义 Vue 扩展（`entries.admin`）：当需要定制交互界面时，使用 `defineAdminPlugin` 注册导航菜单、路由、插槽组件和多语言文案。

无论哪种方式，禁用插件时对应的菜单、路由和插槽都会自动卸载；如果当时正停留在被禁用插件的页面，后台会自动跳回首页 `/`。

## 入口示例（`defineAdminPlugin`）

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

## 可用插槽

- `dashboard:widgets`：仪表盘卡片（例如 `analytics-insights`）
- `editor:toolbar`、`editor:sidebar`、`editor:actions`（例如 `ai-summary`）、`editor:meta`：文章编辑器扩展点
- `settings:sections`：站点设置页面扩展区块，配合 `@openrin/admin-sdk` 的 `ensureSettingsSection(form, id, defaults)` 即可响应式读写 `sections.<id>`。
- `settings:tabs`：站点设置扩展标签页
- `header:actions`：后台顶栏操作区
- `root:overlay`：全局浮层组件

## 管理端内核事件

- `ctx.on("admin:refresh-notices", ...)`：订阅全局后台系统通知刷新（可通过 `getAdminPluginHost().kernel.events.parallel("admin:refresh-notices", { isAdmin, force })` 触发）。
