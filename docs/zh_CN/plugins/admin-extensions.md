# 管理后台扩展

根据交互复杂度选择适合的后台扩展方式；两种方式在插件禁用时都会自动卸载菜单、路由与插槽（停留在被禁用页面时自动跳转回 `/`）：

| 方式 | 适用场景 | 入口位置 |
| :--- | :--- | :--- |
| **声明式资源（`resources.register`）** | 标准 D1 列表/搜索/筛选/表单 CRUD，零 Vue 样板代码 | 服务端 `src/server.ts`（`@openrin/edge-core/resources`） |
| **自定义 Vue 扩展（`defineAdminPlugin`）** | 需要定制交互工作台、弹窗、设置区或仪表盘卡片 | 清单顶层 `admin: "./src/admin.ts"` |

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

## 多语言注册：`addMessages` vs `addLocaleLoader`

- **`admin.addMessages(locale, messages)`**：同步立即注入指定语言的词典（适合极小插件），支持扁平点号键（`{ "plugin.mailbox.nav": "邮箱" }`）与嵌套对象。
- **`admin.addLocaleLoader(loader)`**（推荐）：按需异步懒加载当前语言词典（`(locale) => Promise<Record<string, unknown> | void>`），避免把所有语言一次性打进后台首屏包。

## 可用插槽

| 插槽名 | 渲染位置与用途 |
| :--- | :--- |
| `dashboard:widgets` | 仪表盘卡片（如 `analytics` 总览卡片） |
| `editor:header-actions` | 文章编辑器顶部操作栏（如 `revisions` 历史版本触发按钮） |
| `editor:toolbar` / `editor:sidebar` / `editor:actions` / `editor:meta` | 文章编辑器工具栏、侧栏、操作区（如 `ai-summary`）与设置弹窗元数据 |
| `settings:sections` | 站点设置页区块；配合 `ensureSettingsSection(form, id, defaults)` 响应式读写 `sections.<id>` |
| `settings:tabs` | 站点设置页独立标签页 |
| `header:actions` | 后台顶栏操作区 |
| `shell:notices` | 全局顶部系统通知横幅（如数据库迁移提醒） |
| `sidebar:footer` | 后台侧边栏底部区域（如用户信息与设置入口） |
| `root:overlay` | 全局浮层组件（如右下角静态页面加速刷新提示） |

## 路由布局与内核事件

- **`admin.addRoute(route)` 布局控制**：`meta.wide: true` 取消最大宽度限制；`meta.flush: true` 移除内边距并变为全高 Flex 容器（适合三栏工作台）。
- **`admin.addRootRoute(route)`**：注册顶层全屏路由（如登录页、初始化向导），不嵌套在侧边栏壳层内。
- **`ctx.on("admin:refresh-notices", ...)`**：订阅全局后台通知刷新（可通过 `getAdminPluginHost().kernel.events.parallel("admin:refresh-notices", { isAdmin, force })` 触发）。
