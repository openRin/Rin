# Plugin Examples

Four end-to-end examples matching Rin's real kernel and SDK APIs, from a full-stack plugin down to async queues, settings sections, and live edge fragments.

| Example | Capabilities | Scope |
| :--- | :--- | :---: |
| [Example 1: Full-Stack Guestbook](#example-1-full-stack-guestbook-plugin) | `rin.plugin.json`, D1 migrations, `configSchema`, REST API, declarative resource, MCP, SSR page & zero-Vue island | Full |
| [Example 2: Queue-Driven Async Plugin](#example-2-queue-driven-async-plugin-10ms-cpu-budget) | `entry:after-publish` + `TASK_QUEUE` + idempotent consumer (within 10ms CPU budget) | Intermediate |
| [Example 3: Admin Settings Section](#example-3-admin-settings-section) | `admin:settings-sections` + `createJsonSettingsSection` (with secret masking) | Focused |
| [Example 4: `<cf-live>` Dynamic Fragment](#example-4-cf-live-dynamic-fragment) | `@openrin/edge-core/live` + `sanitizeRenderedHtml` inside cached static pages | Focused |

## Example 1: Full-Stack Guestbook Plugin

| File | Responsibility |
| :--- | :--- |
| `rin.plugin.json` | Declares `manifestVersion: 2`, entrypoints, and `serverCapabilities` |
| `src/server.ts` | Mounts `/v1/guestbook` (externally `/api/v1/guestbook`), declarative Admin table & optional MCP tool |
| `src/migrations.ts` | Creates `guestbook_messages` table and query index |
| `src/config.ts` | Defines `PluginConfigSchema` (including a masked `secret` field) |
| `src/ssr.tsx` | Registers `/guestbook` nav item, SSR page, and entry footer slot |
| `src/island.ts` | Zero-Vue vanilla DOM submission form island |

### 1.1 Manifest `rin.plugin.json`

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

### 1.2 Server Entrypoint `src/server.ts`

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

    // Optional: auto-generate Admin CRUD via @openrin/edge-core/resources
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

    // Optional: expose read-only MCP tool when mcp plugin is enabled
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
    // Host drops ownedTables and KV automatically; run any extra cleanup here
    await kv.delete("last_sync_at");
  },
});
```

<details>
<summary>1.3 D1 Migrations `src/migrations.ts`</summary>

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
<summary>1.4 Config Schema `src/config.ts`</summary>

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
<summary>1.5 SSR Entrypoint `src/ssr.tsx`</summary>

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
<summary>1.6 Zero-Vue Client Island `src/island.ts`</summary>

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

## Example 2: Queue-Driven Async Plugin (10ms CPU Budget)

Cloudflare Workers Free Tier limits each HTTP request to **10ms of CPU time**. Heavy work (AI inference, outbound webhooks, search reindexing) must never use `waitUntil`—enqueue a task to `TASK_QUEUE` via `@openrin/server/task-queue` and process it idempotently.

```mermaid
sequenceDiagram
  participant Client as "Client / Admin"
  participant Worker as "HTTP Worker (10ms CPU cap)"
  participant Queue as "TASK_QUEUE (max_batch_size: 1)"
  participant Consumer as "Queue Consumer"
  participant Store as "D1 + Static Page Cache / Cache Epoch"

  Client->>Worker: "POST /api/v1/entries/:id/publish"
  Worker->>Worker: "Emit entry:after-publish"
  Worker->>Queue: "enqueueTask(env, { type, data })"
  Worker-->>Client: "200 OK (< 5ms CPU)"
  Queue->>Consumer: "Deliver single task"
  Consumer->>Store: "Idempotency check -> write D1 / bump cache_epoch"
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

    // 1. Subscribe to publish event: enqueue only, no blocking I/O
    ctx.on("entry:after-publish", async (payload) => {
      if (!payload.env) return;
      await enqueueTask(payload.env as unknown as RinEnv, {
        type: "publish-ping:notify",
        data: { entryId: payload.entryId, slug: payload.slug },
      });
    });

    // 2. Register idempotent Queue consumer
    ctx.onDispose(
      queue.register("publish-ping:notify", async (data) => {
        const entryId = Number(data.entryId);
        if (!Number.isInteger(entryId) || entryId < 1) return;

        // Idempotency guard against Queue retries
        const dedupKey = `pinged:${entryId}`;
        if (await kv.get<boolean>(dedupKey)) return;

        // Perform lightweight outbound notification...
        await kv.set(dedupKey, true);
      }),
    );
  },
});
```

---

## Example 3: Admin Settings Section

To plug settings into Rin's unified **Settings Center** (`GET/PATCH /api/v1/admin/settings`, see [Admin Console](/en/sdk/plugins/admin-console)) with automatic secret masking, use `admin:settings-sections` and `createJsonSettingsSection`.

Declare the event in `rin.plugin.json` for AOT activation:

```json
{
  "serverCapabilities": {
    "events": ["admin:settings-sections"]
  }
}
```

Then register the section in `src/server.ts`:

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

## Example 4: `<cf-live>` Dynamic Fragment

To refresh live data inside cached static pages, register a fragment with `@openrin/edge-core/live` and sanitize output via `sanitizeRenderedHtml` (`@openrin/markdown/edge`):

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

Render `<cf-live>` inside your SSR template; `/_live/boot.js` automatically batches requests to `POST /_live/batch` or cacheable `GET /_live/f`:

```tsx
<cf-live name="guestbook:stats" trigger="idle">
  <span class="rin-live-badge">...</span>
</cf-live>
```
