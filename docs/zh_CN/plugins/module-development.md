# 功能模块与服务端

Rin 基于 `@openrin/plugin-kernel` 和 `@openrin/edge-core` 运行插件。在 `rin.plugin.json` 顶层声明 `server`、`ssr`、`admin`、`configSchema` 和 `migrations` 等扁平入口键，支持依赖注入、声明式后台资源、`<cf-live>` 实时片段与自动卸载清理。

## 服务端入口（`server`）

使用 `defineServerPlugin` 编写服务端逻辑。所有注册返回的 `Disposer` 都必须交给 `ctx.onDispose(...)`，插件禁用时会按 LIFO 逆序自动注销。

```ts
import { Router } from "@openrin/contracts/router";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";

export default defineServerPlugin({
  id: "guestbook",
  inject: { required: ["router", "db"], optional: ["mcp"] },
  apply(ctx) {
    const router = ctx.require("router");
    const kv = ctx.require("db").kv("guestbook");

    // 挂载路由（外部访问路径为 /api/v1/guestbook/*）
    const app = new Router();
    app.get("/messages", async (c) => {
      const items = (await kv.get<string[]>("messages")) ?? [];
      return c.json({ items });
    });
    ctx.onDispose(router.route("/v1/guestbook", app));

    // 可选接入 MCP：mcp 插件启用时自动注册，禁用时自动注销
    ctx.inject(["mcp"], (s) => {
      const mcp = s.require("mcp");
      return mcp.registerApiTool({
        name: "guestbook_list",
        description: "List guestbook messages",
        inputSchema: { type: "object", properties: {} },
        method: "GET",
        path: "/v1/guestbook/messages",
      });
    });
  },
  async onUninstall({ kv }) {
    // Purge 时触发，随后宿主会自动删除 ownedTables、KV、配置与迁移记录
    await kv.delete("last_sync_at");
  },
});
```

## 服务端能力选型表

| 需求场景 | API / 依赖 | 备注 |
| :--- | :--- | :--- |
| 挂载 HTTP 路由 | `router.route(prefix, sub)` / `router.lazy(prefix, loader)` | `prefix` 以 `/v1/...` 开头，对外统一挂在 `/api/v1/...` |
| 按插件隔离 KV 存储 | `db.kv(pluginId)`（`get` / `set` / `delete` / `list`） | 禁用保留，Purge 自动清空 |
| 订阅跨插件事件 | `ctx.on(event, handler)` | 须同步在 `serverCapabilities.events` 中声明以触发 AOT 激活 |
| 共享 / 可选 DI 服务 | `ctx.provide(name, svc)` + `ctx.inject([deps], cb)` | 推荐可选接入 `mcp`、`queue`、`notifier`、`resources` |
| 自动生成后台 CRUD | `resources.register(pluginId, spec)`（`@openrin/edge-core/resources`） | 基于自有 D1 表生成 `/resources/:pluginId/:resourceId` 与 API |
| 缓存页局部动态刷新 | `LiveEngineService`（`@openrin/edge-core/live`） | 提供 `<cf-live>` 实时片段 |
| 控制边缘/静态缓存作用域 | `@openrin/server/cache-scope` | 使用 `cacheScopeMiddleware`、`setCacheScope`、`resourceCacheScope`、`skipD1Bookmark` |
| 扩展系统设置区 | `ctx.on("admin:settings-sections", ...)` | 注册 `AdminSettingsSection`（`read` / `write` / `afterWrite`） |
| 消费入站邮件 / Queue / 通知 | `email.register` / `queue.register` / `notifier.registerProvider` | 须在 `serverCapabilities.services` 声明对应服务 |

> 服务端工具请统一从叶子子路径导入：`@openrin/server/auth`、`@openrin/server/errors`、`@openrin/server/task-queue`、`@openrin/server/cache-scope`、`@openrin/server/utils`。

## SSR 入口（`ssr`）

使用 `defineSsrPlugin` 注册导航项、自定义页面、插槽与批次查询扩展：

```tsx
/** @jsxImportSource @openrin/jsx */
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import type { RinTheme, ThemeSiteViewModel } from "@openrin/theme-sdk";
import { Container, Heading, Text } from "@openrin/ui/ssr";

export default defineSsrPlugin({
  id: "guestbook",
  inject: ["ssr"],
  apply(ctx) {
    const ssr = ctx.require("ssr");

    ctx.onDispose(
      ssr.addNavItem(() => ({ label: "Guestbook", path: "/guestbook" }), { order: 35 }),
    );

    ctx.onDispose(
      ssr.addPage<{ count: number }>({
        id: "guestbook",
        match: (path) => (path === "/guestbook" ? {} : null),
        load: async () => ({ data: { count: 0 } }),
        render: ({ data, theme, site, render, slots }) => {
          const Layout = (theme as unknown as RinTheme).Layout;
          return (
            <Layout
              site={site as unknown as ThemeSiteViewModel}
              render={render as never}
              headerActions={slots.headerActions as never}
              title="Guestbook"
            >
              <Container>
                <Heading level={1}>Guestbook</Heading>
                <Text>Messages: {data.count}</Text>
              </Container>
            </Layout>
          );
        },
      }),
    );
  },
});
```

- **复用主题布局**：所有主题都导出 `Layout`，插件页面可直接复用当前主题页头、页脚与样式体系。
- **插槽注入（`ssr.addSlot`）**：支持通用区域及文章详情插槽（`entry:meta`、`entry:before-content`、`entry:after-prose`、`entry:after-content`），其中 `entry:after-prose` 位于正文下方、标签与评论之前。
- **单批次扩展（`ssr.extendPageBatch`）**：支持扩展 `"entries"` 与 `"entry"` 批次（含 `filter`、`afterBatch` 与可选 `ssrMedia` 服务），避免额外的串行 D1 往返。

## 插件内聚多语言与样式

- **插件本地 `src/i18n/`**：自行维护 `zh-CN`、`zh-TW`、`en`、`ja` 词典；管理端通过 `admin.addLocaleLoader(loadPluginAdminLocale)` 按需加载，服务端错误在 `src/server.ts` 注册，无需耦合进 `@openrin/i18n`。
- **样式令牌**：在 `.less` 或 Vue `<style lang="less">` 中直接消费宿主注入的 `var(--rin-*)` 变量，**禁止**裸写 `@import "@openrin/ui/styles/*.less"`。

## 配置表单与 D1 迁移

- **`configSchema`**：导出 `PluginConfigField[]`（支持 `string`、`textarea`、`secret`、`number`、`boolean`、`select`、`multiselect`、`stringArray`、`url`、`color`、`group`）。后台自动生成配置弹窗，`secret` 字段自动脱敏。
- **`migrations`**：指向导出 `readonly PluginMigration[]` 的 TypeScript 文件（如 `./src/migrations.ts`）。禁用时保留数据表，执行 Purge 时由宿主统一删除。
