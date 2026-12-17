# 边缘内核（`@openrin/edge-core`）

`@openrin/edge-core` 是 Rin 的底层运行时底座，只处理 Cloudflare 平台相关的基础能力，不包含任何博客业务。

Rin 内置的认证、文章、媒体库、渲染器以及所有功能插件都运行在这套底座上。你也可以单独引入它来搭建留言板、文档站或状态页等小型应用。

## 核心能力

`@openrin/edge-core` 把常见的 Cloudflare 能力整理成了几个统一的接口：

- 数据库与插件数据隔离（`@openrin/edge-core/drivers`）：封装 D1 查询、读写书签、按插件隔离的 KV 存储以及表归属登记，彻底清理插件时可以连带删掉它的表、KV 和迁移记录。
- 局部实时片段（`@openrin/edge-core/live`）：在静态 HTML 中插入 `<cf-live>` 标签，按页面加载、进入视口、空闲或用户交互等时机，向服务端请求局部 HTML 片段或按需加载交互脚本。
- 声明式后台管理（`@openrin/edge-core/resources`）：在服务端调用 `resources.register(pluginId, spec)` 描述数据表、字段、筛选器和操作，管理后台就会自动生成对应的列表页、表单和 `/api/v1/admin/resources/*` 接口，不用手写重复的 Vue 页面。

## 实时片段示例

下面演示如何通过 `@openrin/edge-core/live` 和 `@openrin/plugin-kernel` 注册一个实时计数的 `<cf-live>` 片段：

```ts
import { definePlugin } from "@openrin/plugin-kernel";

const guestbook = definePlugin({
  id: "guestbook",
  inject: ["db", "live"],
  apply(ctx) {
    const db = ctx.require("db");
    const live = ctx.require("live");

    ctx.onDispose(
      live.fragment("gb:count", {
        cacheable: true,
        maxAge: 10,
        render: async () => `<span>${(await db.scalar("SELECT COUNT(*) FROM gb_notes")) ?? 0}</span>`,
      }),
    );
  },
});
```
