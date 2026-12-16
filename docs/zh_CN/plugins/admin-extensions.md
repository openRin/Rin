# 管理后台扩展开发指南（v2）

功能插件可通过 `rin-plugin.json` 中的 `entries.admin` 注册导航菜单、动态路由、插槽组件（Slots）、多语言文案与配置表单。插件禁用时，所有通过 `ctx.onDispose(...)` 注册的扩展会自动卸载，若用户正停留在被禁用插件的页面，后台会自动跳转回首页 `/`。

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
