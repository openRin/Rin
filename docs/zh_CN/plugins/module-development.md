# 功能插件开发指南（v3）

Rin v3 使用 `@openrin/plugin-kernel` 与 `@openrin/edge-core` 提供 Cordis 风格的微内核与边缘基础设施能力：插件通过分片入口（`server`、`ssr`、`admin`、`configSchema`、`migrations`）运行，并支持 `Service`、`ctx.inject` 响应式依赖、Tag-Based Static Engine、双模 `<cf-live>`、声明式后台资源与确定性 LIFO `Dispose`。

---

## 1. Server 入口（`entries.server`）

使用 `defineServerPlugin` 定义服务端扩展。所有注册操作返回的 `Disposer` 应传入 `ctx.onDispose(...)`，插件禁用时会自动按逆序清理。

```ts
import { Router } from "@openrin/contracts/router";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";

export default defineServerPlugin({
  id: "guestbook",
  inject: ["server"],
  apply(ctx, config) {
    const server = ctx.require("server");

    // 1. 挂载路由：/api/v1/plugins/guestbook/*
    const app = new Router();
    app.get("/messages", async (c) => {
      const kv = server.kv;
      const items = (await kv.get<string[]>("messages")) ?? [];
      return c.json({ items });
    });
    ctx.onDispose(server.mountRoutes("/api/v1/plugins/guestbook", app));

    // 2. 可选集成 MCP 服务（当 mcp 插件启用时自动注册工具，mcp 禁用时自动注销）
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
    // Purge 清理时由宿主自动触发；宿主随后会自动删除插件表、plugin_kv、配置和迁移记录
  },
});
```

### Server 常用能力

- **`server.mountRoutes(prefix, router)`**：挂载插件专属 REST API（支持 `/api/v1/plugins/<id>/*` 或自定义公开路由）。
- **`server.kv`**：基于 `plugin_kv` 表的插件隔离 KV 存储（`get` / `set` / `delete` / `list`）。
- **`server.on(event, handler)`**：订阅核心生命周期事件（如 `entry:published`、`entry:deleted`、`comment:created` 等）。
- **`ctx.provide(name, service)` & `ctx.inject([deps], cb)`**：注册共享服务或声明强依赖（`inject` 数组）与可选依赖（`apply` 内部 `ctx.inject`）。当 `mcp` 插件启用时，`mcp.registerTool(...)` / `mcp.registerApiTool(...)` 会自动生效；`mcp` 禁用时会自动清理，不影响插件本身运行。
- **`resources.register(pluginId, spec)`（`@openrin/edge-core/resources`）**：通过声明式 Schema 直接将自有 D1 表暴露为管理后台 CRUD 页面与 `/api/v1/admin/resources/*` 接口，无需手写后台 Vue 页面。
- **Static & Live（`@openrin/edge-core/static` / `live`）**：支持 `staticEngine.page()` / `staticEngine.invalidate(tags)` 按标签增量刷新 PoP 与 R2 镜像，以及 `live.fragment()` 提供 `<cf-live>` 零 JS 服务端动态片段。

---

## 2. SSR 入口（`entries.ssr`）

使用 `defineSsrPlugin` 扩展公共站点的导航、页面、Slot 卡片及客户端 Island 水合：

```tsx
/** @jsxImportSource @openrin/theme-sdk */
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import { Container, Heading, Text } from "@openrin/theme-sdk";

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

> 主题插件（`kind: "theme"`）必须导出 `Layout: (props: ThemeLayoutProps) => SsrNode`，以便任意插件注册的 SSR 页面复用当前主题的页头、页脚与视觉框架。

---

## 3. 配置 Schema（`entries.configSchema`）与 D1 迁移（`entries.migrations`）

- **`entries.configSchema`**：导出 `PluginConfigField[]`（支持 `string`、`textarea`、`secret`、`number`、`boolean`、`select`、`multiselect`、`stringArray`、`url`、`color`、`group`）。后台 **功能模块 → 配置** 会自动生成表单，保存后自动递增 `cacheEpoch` 并触发热重载；`secret` 字段在响应中自动掩码。
- **`entries.migrations`**：放置标准 `.sql` 迁移文件（如 `0001_init.sql`）。插件专属表归属该插件，禁用时保留数据，执行 **Purge** 时由宿主自动清理。
