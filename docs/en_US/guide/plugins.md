# Installing & Managing Plugins (`RIN_PLUGINS`)

Community themes and plugins are **bundled statically during `bun run build`**, keeping cold starts fast and runtime dependencies at zero. Manage them visually in Admin or via `RIN_PLUGINS`.

> [!NOTE]
> When `RIN_PLUGINS` is empty, Rin emits deterministic empty stubs with zero network calls.

---

## Installing Plugins

### Option 1: One-Click in Admin (GitHub App)

1. Open **Admin → Modules**, click **Create GitHub App**, and install it on your Rin repo.
2. Add a plugin spec (for example `openRin/theme-shiue#main`).
3. Click **Deploy Now** to sync `RIN_PLUGINS` and trigger a fresh GitHub Actions build.

### Option 2: Set `RIN_PLUGINS` Manually

Separate entries with newlines, commas, or spaces (`#` starts a comment):

```env
RIN_PLUGINS="
  openRin/theme-shiue#main
  https://github.com/owner/rin-plugin-guestbook@v1.0.0
  https://github.com/owner/monorepo/tree/main/packages/my-plugin
"
```

Point directly to a local directory during development:

```bash
RIN_PLUGINS="local:./my-plugin" bun run build
```

> [!TIP]
> Provide `GITHUB_TOKEN` in your build environment if you install from private GitHub repositories.

---

## Building Your Own Plugin or Theme

Rin plugins run on `@openrin/plugin-kernel` and `@openrin/edge-core` with split entrypoints (`server`, `ssr`, `admin`), dependency injection, and clean Purge support:

- [Architecture & Manifest (`rin-plugin.json`)](../plugins/overview.md) — Manifest schema, split entries, and lifecycle cleanup
- [Theme Development](../plugins/theme-development.md) — `defineTheme`, shared `Layout`, and styling
- [Feature Plugin Development](../plugins/module-development.md) — `defineServerPlugin`, `defineSsrPlugin`, MCP tools, and D1 migrations
- [Admin Extensions](../plugins/admin-extensions.md) — Declarative CRUD resources & custom Vue slots
- [Testing & Publishing](../plugins/testing-and-publishing.md) — `local:` debugging and release checklist

### Minimal Starter

```bash
bun add -D @openrin/plugin-kernel @openrin/contracts @openrin/theme-sdk
```

**1. `rin-plugin.json`**

```json
{
  "manifestVersion": 2,
  "id": "hello-plugin",
  "kind": "plugin",
  "name": "Hello Plugin",
  "version": "1.0.0",
  "server": "./src/server.ts"
}
```

**2. `src/server.ts`**

```ts
import { Router } from "@openrin/contracts/router";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";

export default defineServerPlugin({
  id: "hello-plugin",
  inject: ["router"],
  apply(ctx) {
    const router = ctx.require("router");
    const app = new Router();
    app.get("/ping", (c) => c.json({ ok: true }));
    ctx.onDispose(router.route("/v1/plugins/hello-plugin", app));
  },
});
```
