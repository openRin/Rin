# 插件开发实战示例

本文提供四个对齐 Rin 真实内核与 SDK 的端到端示例，从完整全栈插件到异步队列、系统设置区块与动态片段。

| 示例 | 核心能力 | 难度 |
| :--- | :--- | :---: |
| [示例 1：全栈留言板（Guestbook）](#示例-1全栈留言板插件guestbook) | `rin.plugin.json`、D1 迁移、`configSchema`、REST API、声明式资源、MCP、SSR 页面与零框架 Island | 完整 |
| [示例 2：Queue 异步插件](#示例-2queue-驱动的异步插件10ms-cpu-约束) | `entry:after-publish` + `TASK_QUEUE` + 幂等消费者（严守 10ms CPU 预算） | 进阶 |
| [示例 3：管理后台设置区块](#示例-3管理后台设置区块) | `admin:settings-sections` + `createJsonSettingsSection`（含密钥脱敏） | 轻量 |
| [示例 4：`<cf-live>` 动态片段](#示例-4cf-live-动态片段) | `@openrin/edge-core/live` + `sanitizeRenderedHtml` 在缓存页内局部刷新 | 轻量 |

## 示例 1：全栈留言板插件（Guestbook）

| 文件 | 职责 |
| :--- | :--- |
| `rin.plugin.json` | 声明 `manifestVersion: 2`、各运行时入口与 `serverCapabilities` |
| `src/server.ts` | 挂载 `/v1/guestbook`（外部 `/api/v1/guestbook`）、声明式后台表格与可选 MCP 工具 |
| `src/migrations.ts` | 创建 `guestbook_messages` 表与查询索引 |
| `src/config.ts` | 定义后台自动生成表单的 `PluginConfigSchema`（含 `secret` 脱敏字段） |
| `src/ssr.tsx` | 注册 `/guestbook` 导航、SSR 页面与文章详情底部插槽 |
| `src/island.ts` | 零 Vue 原生 DOM 留言提交表单交互岛 |

### 1.1 清单文件 `rin.plugin.json`

```json
{
  "manifestVersion": 2,
  "id": "guestbook",
  "kind": "plugin",
  "name": "Guestbook",
  "description": "Community visitor guestbook powered by D1 & MCP",
  "version": "1.0.0",
  "defaultEnabled": true,
  "server": "./src/server.ts",
  "ssr": "./src/ssr.tsx",
  "configSchema": "./src/config.ts",
  "migrations": "./src/migrations.ts",
  "islands": {
    "GuestbookForm": "./src/island.ts"
  },
  "styles": "./src/styles/guestbook.less",
  "serverCapabilities": {
    "routes": ["/v1/guestbook"],
    "publicReadRoutes": ["/v1/guestbook"],
    "services": ["mcp", "resources"]
  },
  "i18n": {
    "zh-CN": {
      "name": "留言板",
      "description": "基于 D1 与 MCP 的访客留言板"
    }
  }
}
```

### 1.2 服务端入口 `src/server.ts`

```ts
import { v } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import { prepSql, sql } from "@openrin/db";
import type { ResourceRuntimeService } from "@openrin/edge-core/resources";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { cacheScopeMiddleware } from "@openrin/server/cache-scope";
import { validateJson } from "@openrin/server/errors";
import type { ServerEnv } from "@openrin/server/runtime";
import { GUESTBOOK_CONFIG_SCHEMA } from "./config.ts";
import { GUESTBOOK_MIGRATIONS } from "./migrations.ts";

const CreateMessageSchema = v.object({
  author: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(40)),
  content: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(500)),
});

export default defineServerPlugin<{ requireApproval?: boolean }>({
  id: "guestbook",
  name: "Guestbook",
  defaultEnabled: true,
  ownedTables: ["guestbook_messages"],
  migrations: GUESTBOOK_MIGRATIONS,
  configSchema: GUESTBOOK_CONFIG_SCHEMA,
  inject: { required: ["router", "db"], optional: ["resources", "mcp"] },

  apply(ctx, config) {
    const router = ctx.require("router");
    const dbService = ctx.require("db");

    const app = new Router<ServerEnv>();
    app.use("*", cacheScopeMiddleware("guestbook"));

    app.get("/", async (c) => {
      const d1 = dbService.raw as unknown as D1Database;
      const res = await prepSql(
        d1,
        sql`SELECT id, author, content, created_at
            FROM guestbook_messages
            WHERE status = 'approved'
            ORDER BY id DESC
            LIMIT 50`,
      ).all();
      return c.json({ items: res.results ?? [] });
    });

    app.post("/", validateJson(CreateMessageSchema, "common.invalidInput"), async (c) => {
      const body = c.get("validatedJson") as v.InferOutput<typeof CreateMessageSchema>;
      const d1 = dbService.raw as unknown as D1Database;
      const status = config.requireApproval ? "pending" : "approved";
      const nowIso = new Date().toISOString();

      await prepSql(
        d1,
        sql`INSERT INTO guestbook_messages (author, content, status, created_at)
            VALUES (${body.author}, ${body.content}, ${status}, ${nowIso})`,
      ).run();

      return c.json({ ok: true, status }, 201);
    });

    ctx.onDispose(router.route("/v1/guestbook", app as unknown as Router));

    // 可选：通过 @openrin/edge-core/resources 自动生成后台管理表格
    ctx.inject(["resources"], (resCtx) => {
      const resources = resCtx.require("resources") as ResourceRuntimeService;
      resCtx.onDispose(
        resources.register("guestbook", {
          id: "messages",
          label: "Guestbook",
          icon: "message-square",
          navOrder: 50,
          permission: "site:manage",
          source: { kind: "d1-table", table: "guestbook_messages" },
          columns: [
            { key: "author", label: "Author", searchable: true },
            { key: "content", label: "Content", searchable: true },
            {
              key: "status",
              label: "Status",
              type: "badge",
              badgeTones: { approved: "success", pending: "warning" },
            },
          ],
          invalidateTags: ["guestbook"],
        }),
      );
    });

    // 可选：当 mcp 插件启用时，自动暴露只读查询工具
    ctx.inject(["mcp"], (mcpCtx) => {
      const mcp = mcpCtx.require("mcp");
      mcpCtx.onDispose(
        mcp.registerApiTool({
          name: "guestbook_list",
          description: "List approved guestbook messages",
          inputSchema: { type: "object", properties: {} },
          method: "GET",
          path: "/v1/guestbook",
        }),
      );
    });
  },

  async onUninstall({ kv }) {
    // 宿主会自动删除 ownedTables 与 KV，此处可执行额外外部清理
    await kv.delete("last_sync_at");
  },
});
```

<details>
<summary>1.3 D1 数据库迁移 `src/migrations.ts`</summary>

```ts
import type { PluginMigration } from "@openrin/plugin-kernel/server";

export const GUESTBOOK_MIGRATIONS: readonly PluginMigration[] = [
  {
    name: "001_init",
    ownedTables: ["guestbook_messages"],
    sql: `
      CREATE TABLE IF NOT EXISTS guestbook_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        author TEXT NOT NULL,
        content TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'approved',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_guestbook_status_created
        ON guestbook_messages (status, created_at DESC);
    `,
  },
];

export default GUESTBOOK_MIGRATIONS;
```

</details>

<details>
<summary>1.4 配置 Schema `src/config.ts`</summary>

```ts
import type { PluginConfigSchema } from "@openrin/plugin-kernel/schema";

export const GUESTBOOK_CONFIG_SCHEMA: PluginConfigSchema = [
  {
    key: "requireApproval",
    label: "Require moderation before publishing",
    type: "boolean",
    defaultValue: false,
  },
  {
    key: "webhookSecret",
    label: "Notification Webhook Secret",
    type: "secret",
    description: "Stored securely; masked as •••••••• when read back",
  },
];

export default GUESTBOOK_CONFIG_SCHEMA;
```

</details>

<details>
<summary>1.5 SSR 入口 `src/ssr.tsx`</summary>

```tsx
/** @jsxImportSource @openrin/jsx */
import type { SsrNode } from "@openrin/jsx";
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import type { RinTheme, ThemeSiteViewModel } from "@openrin/theme-sdk";
import { Column, Container, Text } from "@openrin/ui/ssr";

interface MessageRow {
  id: number;
  author: string;
  content: string;
  created_at: string;
}

export default defineSsrPlugin({
  id: "guestbook",
  inject: ["ssr"],
  apply(ctx) {
    const ssr = ctx.require("ssr");

    ctx.onDispose(
      ssr.addNavItem(
        (site) => {
          const s = site as unknown as ThemeSiteViewModel;
          return { label: s.locale === "zh-CN" ? "留言板" : "Guestbook", path: "/guestbook" };
        },
        { order: 40 },
      ),
    );

    ctx.onDispose(
      ssr.addPage<{ items: MessageRow[] }>({
        id: "guestbook",
        match: (path) => (path === "/guestbook" ? {} : null),
        async load({ db }) {
          const res = await db
            .prepare(
              "SELECT id, author, content, created_at FROM guestbook_messages WHERE status = 'approved' ORDER BY id DESC LIMIT 30",
            )
            .all<MessageRow>();
          return { data: { items: res.results ?? [] } };
        },
        render({ data, theme, site, render, slots, renderIsland }) {
          const t = theme as unknown as RinTheme;
          const s = site as unknown as ThemeSiteViewModel;
          const Layout = t.Layout;
          const formIsland = renderIsland({
            name: "GuestbookForm",
            hydrate: "idle",
            props: { locale: s.locale },
          });

          return (
            <Layout
              site={s}
              render={render as never}
              headerActions={slots.headerActions as never}
              title="Guestbook"
            >
              <Container>
                <Column gap={4}>
                  <Text as="h1" size="xl" weight="bold">
                    Guestbook
                  </Text>
                  {formIsland as SsrNode}
                  {data.items.map((item) => (
                    <div key={item.id} class="rin-guestbook-item">
                      <strong>{item.author}</strong>
                      <p>{item.content}</p>
                    </div>
                  ))}
                </Column>
              </Container>
            </Layout>
          );
        },
      }),
    );

    ctx.onDispose(
      ssr.addSlot("entry:after-content", ({ mode }) => {
        if (mode !== "entry") return null;
        return (
          <div class="rin-guestbook-cta">
            <a href="/guestbook">Leave a note in the Guestbook →</a>
          </div>
        );
      }),
    );
  },
});
```

</details>

<details>
<summary>1.6 零框架客户端岛屿 `src/island.ts`</summary>

```ts
import { el, showToast } from "@openrin/ui/dom";

export interface GuestbookIslandProps {
  locale: string;
}

export function mount(container: HTMLElement, _props: GuestbookIslandProps): void {
  const authorInput = el("input", {
    type: "text",
    placeholder: "Your name",
    required: true,
    maxLength: 40,
  });
  const contentInput = el("textarea", {
    placeholder: "Write a message...",
    required: true,
    maxLength: 500,
    rows: 3,
  });
  const submitBtn = el("button", { type: "submit" }, "Send");

  const form = el(
    "form",
    {
      class: "rin-guestbook-form",
      onSubmit: async (ev: Event) => {
        ev.preventDefault();
        submitBtn.setAttribute("disabled", "true");
        try {
          const res = await fetch("/api/v1/guestbook", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              author: authorInput.value,
              content: contentInput.value,
            }),
          });
          if (!res.ok) throw new Error("Submit failed");
          authorInput.value = "";
          contentInput.value = "";
          showToast("Message submitted!", "success");
        } catch {
          showToast("Failed to submit message.", "error");
        } finally {
          submitBtn.removeAttribute("disabled");
        }
      },
    },
    authorInput,
    contentInput,
    submitBtn,
  );

  container.replaceChildren(form);
}
```

</details>

---

## 示例 2：Queue 驱动的异步插件（10ms CPU 约束）

Cloudflare Workers Free Tier 每次 HTTP 请求仅有 **10ms CPU 时间**预算。耗时操作（AI 推理、外部 Webhook 推送、全文索引重建）绝不能使用 `waitUntil`，而应通过 `@openrin/server/task-queue` 投递到 `TASK_QUEUE`，并在幂等消费者中执行。

```mermaid
sequenceDiagram
  participant Client as "客户端 / 管理后台"
  participant Worker as "HTTP Worker (10ms CPU 上限)"
  participant Queue as "TASK_QUEUE (max_batch_size: 1)"
  participant Consumer as "Queue Consumer"
  participant Store as "D1 + Static Page Cache / Cache Epoch"

  Client->>Worker: "POST /api/v1/entries/:id/publish"
  Worker->>Worker: "触发 entry:after-publish 事件"
  Worker->>Queue: "enqueueTask(env, { type, data })"
  Worker-->>Client: "200 OK (耗时 < 5ms CPU)"
  Queue->>Consumer: "投递单条任务"
  Consumer->>Store: "幂等检查 -> 写入 D1 / 递增 cache_epoch"
```

### `rin.plugin.json`

```json
{
  "manifestVersion": 2,
  "id": "publish-ping",
  "kind": "plugin",
  "name": "Publish Ping",
  "version": "1.0.0",
  "server": "./src/server.ts",
  "serverCapabilities": {
    "events": ["entry:after-publish"],
    "services": ["queue"]
  }
}
```

### `src/server.ts`

```ts
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import { enqueueTask } from "@openrin/server/task-queue";

export default defineServerPlugin({
  id: "publish-ping",
  inject: ["queue", "db"],
  apply(ctx) {
    const queue = ctx.require("queue");
    const kv = ctx.require("db").kv("publish-ping");

    // 1. 订阅发布事件：仅入队，不在 HTTP 请求中执行耗时网络 I/O
    ctx.on("entry:after-publish", async (payload) => {
      if (!payload.env) return;
      await enqueueTask(payload.env as unknown as RinEnv, {
        type: "publish-ping:notify",
        data: { entryId: payload.entryId, slug: payload.slug },
      });
    });

    // 2. 注册幂等 Queue 消费者
    ctx.onDispose(
      queue.register("publish-ping:notify", async (data) => {
        const entryId = Number(data.entryId);
        if (!Number.isInteger(entryId) || entryId < 1) return;

        // 幂等保护：避免 Queue 重试导致重复推送
        const dedupKey = `pinged:${entryId}`;
        if (await kv.get<boolean>(dedupKey)) return;

        // 执行轻量级外部通知...
        await kv.set(dedupKey, true);
      }),
    );
  },
});
```

---

## 示例 3：管理后台设置区块

当需要把插件设置整合进 Rin 原生的 **设置中心**（`GET/PATCH /api/v1/admin/settings`，参见 [Admin Console 平台插件](/sdk/plugins/admin-console)）并自动脱敏密钥时，使用 `admin:settings-sections` 与 `createJsonSettingsSection`。

首先在 `rin.plugin.json` 中声明事件以触发 AOT 激活：

```json
{
  "serverCapabilities": {
    "events": ["admin:settings-sections"]
  }
}
```

然后在 `src/server.ts` 中注册：

```ts
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { createJsonSettingsSection } from "@openrin/server/host-settings-sections";

interface DigestSettings {
  enabled: boolean;
  webhookSecret: string;
}

const digestSettingsSection = createJsonSettingsSection<DigestSettings>({
  id: "digest",
  key: "plugin:digest:settings",
  defaults: { enabled: false, webhookSecret: "" },
  secretField: "webhookSecret",
  toAdmin(stored) {
    return {
      enabled: stored.enabled,
      hasWebhookSecret: Boolean(stored.webhookSecret),
    };
  },
});

export default defineServerPlugin({
  id: "digest",
  apply(ctx) {
    ctx.on("admin:settings-sections", (sections) => [...sections, digestSettingsSection]);
  },
});
```

---

## 示例 4：`<cf-live>` 动态片段

当需要在静态缓存页面上局部刷新实时数据时，使用 `@openrin/edge-core/live` 注册片段，并配合 `@openrin/markdown/edge` 的 `sanitizeRenderedHtml` 确保 HTML 安全：

```ts
import { LiveEngineService } from "@openrin/edge-core/live";
import { sanitizeRenderedHtml } from "@openrin/markdown/edge";

const live = new LiveEngineService({
  sanitizeHtml: (html) => sanitizeRenderedHtml(html),
});

live.fragment("guestbook:stats", {
  cacheable: true,
  maxAge: 30,
  async render() {
    return `<span class="rin-live-badge">Online</span>`;
  },
});
```

在 SSR 模板中直接输出 `<cf-live>` 自定义标签，浏览器端由 `/_live/boot.js` 自动批量请求 `POST /_live/batch` 或可缓存的 `GET /_live/f`：

```tsx
<cf-live name="guestbook:stats" trigger="idle">
  <span class="rin-live-badge">...</span>
</cf-live>
```
