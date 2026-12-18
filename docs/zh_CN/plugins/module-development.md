# 功能模块与服务端

Rin 基于 `@openrin/plugin-kernel` 和 `@openrin/edge-core` 运行插件。插件按 `server`、`ssr`、`admin`、`configSchema` 和 `migrations` 拆分入口，支持服务注入、局部实时片段、声明式后台资源和自动卸载清理。

## 服务端入口（`entries.server`）

使用 `defineServerPlugin` 编写服务端逻辑。所有注册操作返回的清理函数都传给 `ctx.onDispose(...)`，插件禁用时会自动按逆序注销。

```ts
import { Router } from "@openrin/contracts/router";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";

export default defineServerPlugin({
  id: "guestbook",
  inject: ["server"],
  apply(ctx, config) {
    const server = ctx.require("server");

    // 挂载路由：/api/v1/plugins/guestbook/*
    const app = new Router();
    app.get("/messages", async (c) => {
      const items = (await server.kv.get<string[]>("messages")) ?? [];
      return c.json({ items });
    });
    ctx.onDispose(server.mountRoutes("/api/v1/plugins/guestbook", app));

    // 可选接入 MCP：mcp 插件启用时自动注册工具，禁用时自动注销
    ctx.inject(["mcp"], (s) => {
      const mcp = s.require("mcp");
      return mcp.registerApiTool({
        name: "guestbook_list",
        description: "List guestbook messages",
        inputSchema: { type: "object", properties: {} },
        endpoint: "/api/v1/plugins/guestbook/messages",
      });
    });
  },
  async onUninstall({ db, kv }) {
    // 彻底清理（Purge）时触发，随后宿主会自动删除插件表、KV、配置和迁移记录
  },
});
```

常用的服务端能力：

- `server.mountRoutes(prefix, router)`：挂载插件专属的 REST API。
- `server.kv`：按插件隔离的 KV 存储（`get`、`set`、`delete`、`list`）。
- `server.on(event, handler)`：订阅核心事件，例如 `entry:published`、`entry:deleted`、`comment:created`。
- `ctx.provide(name, service)` 与 `ctx.inject([deps], cb)`：提供共享服务，或声明强依赖（写在顶层 `inject` 数组）与可选依赖（写在 `apply` 内部）。内置的 `comments`、`moments`、`friends`、`search` 和 `analytics` 都是用这种方式可选接入 `mcp` 的。
- `resources.register(pluginId, spec)`（来自 `@openrin/edge-core/resources`）：通过 Schema 把插件自有 D1 表直接暴露为管理后台 CRUD 页面和 `/api/v1/admin/resources/*` 接口，省去手写后台页面的工作。
- `@openrin/edge-core/live`：用 `live.fragment()` 提供 `<cf-live>` 动态片段。
- `@openrin/server/cache-scope`（`cacheScopeMiddleware`、`setCacheScope`、`resourceCacheScope`、`getCacheScope`、`isStaticSyncDeferred`、`skipD1Bookmark`）：以强类型方式声明变更路由的边缘缓存与静态页面缓存失效作用域，避免手写裸响应头。（请统一从 `@openrin/server/auth`、`@openrin/server/errors`、`@openrin/server/task-queue`、`@openrin/server/utils` 等叶子子路径导入服务端工具。）
- `ctx.on("admin:settings-sections", ...)`：注册声明式 `AdminSettingsSection`（`read`、`write`、`afterWrite`），将插件配置挂载到 `GET/PATCH /v1/admin/settings` 的 `sections.<id>` 中；记得在 `rin.plugin.json` 的 `serverCapabilities.events` 中声明 `"admin:settings-sections"` 以便 AOT 按需激活。
- `email.register(id, handler)`：注入 `"email"` 服务并监听 Cloudflare Email Routing 入站邮件（需在 `serverCapabilities.services` 中声明 `"email"` 以便 AOT 调度）。
- `notifier.registerProvider(...)` / `notifier.registerEvent(...)`：向统一通知中心注册自定义渠道提供方或可订阅事件，通过 `notifier.enqueue(event, payload)` 异步投递。

## SSR 入口（`entries.ssr`）

使用 `defineSsrPlugin` 为公开站点添加导航链接、自定义页面、插槽卡片或客户端交互组件：

```tsx
/** @jsxImportSource @openrin/jsx */
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import { Container, Heading, Text } from "@openrin/ui/ssr";

export default defineSsrPlugin({
  id: "guestbook",
  inject: ["ssr"],
  apply(ctx) {
    const ssr = ctx.require("ssr");

    ctx.onDispose(
      ssr.addNavItem((site) => ({ label: "Guestbook", path: "/guestbook" }), { order: 35 }),
    );

    ctx.onDispose(
      ssr.addPage({
        id: "guestbook",
        pattern: "/guestbook",
        load: async () => ({ count: 0 }),
        render: ({ theme, site, loaded }) => (
          <theme.Layout site={site} title="Guestbook" path="/guestbook">
            <Container>
              <Heading level={1}>Guestbook</Heading>
              <Text>Messages: {loaded.count}</Text>
            </Container>
          </theme.Layout>
        ),
      }),
    );
  },
});
```

所有主题都会导出通用的 `Layout` 组件，因此插件注册的 SSR 页面可以直接复用当前主题的页头、页脚和整体样式。插件可以通过 `ssr.addSlot(...)` 向通用页面区域及文章详情插槽（`entry:meta`、`entry:before-content`、`entry:after-prose`、`entry:after-content`）注入节点，其中 `entry:after-prose` 会接收文章与站点上下文并渲染在正文下方、标签与评论区之前。插件还可以通过 `ssr.extendPageBatch("entries" | "entry", contributor)`（支持 `filter` 过滤条件、`afterBatch` 后置钩子以及可选的 `ssrMedia` 媒体变体服务）在单次 D1 批处理中扩展公开文章与详情页数据。

## 插件内聚多语言与样式

- **插件本地 `src/i18n/`**：每个插件自行维护 `src/i18n/` 词典（`zh-CN`、`zh-TW`、`en`、`ja`）。在管理端入口（`src/admin.ts`）通过 `ctx.onDispose(admin.addLocaleLoader(loadPluginAdminLocale))` 按需注入后台文案；服务端错误文案在 `src/server.ts` 注册，前台 SSR/Island 文案由插件自身按语言加载，无需修改核心 `@openrin/i18n` 包。
- **直接使用 `var(--rin-*)` 变量**：宿主已全局加载设计令牌，插件的 `.less` 或 Vue `<style lang="less">` 应直接消费 `var(--rin-*)` CSS 变量，**不要**裸写 `@import "@openrin/ui/styles/*.less"`。

## 配置表单与 D1 迁移

- `entries.configSchema`：导出 `PluginConfigField[]`（支持 `string`、`textarea`、`secret`、`number`、`boolean`、`select`、`multiselect`、`stringArray`、`url`、`color`、`group`）。管理后台会自动生成配置弹窗，保存时刷新缓存并热重载插件，`secret` 字段在接口响应中会自动脱敏。
- `entries.migrations`：放置标准 `.sql` 迁移文件（如 `0001_init.sql`）。插件禁用时数据表会保留，执行彻底清理时由宿主统一删除。
