# Community Plugins & Themes

Rin bundles plugins and themes at build time during `bun run build`, so there is no runtime downloading. When no community plugins are configured, Rin makes no extra network requests and adds no extra bundle size.

## Installing Plugins

### Via Admin (GitHub App)

1. Open **Admin → Modules**, click **Create GitHub App**, and install it on your Rin repository.
2. Add a plugin or theme repository such as `openRin/theme-shiue#main`.
3. Click **Deploy**, and Admin will update the repository variable and trigger a GitHub Actions build.

### Manually via `RIN_PLUGINS`

You can also set `RIN_PLUGINS` in your build environment using newlines, commas, or spaces as separators (`#` starts a comment):

```env
RIN_PLUGINS="
  openRin/theme-shiue#main
  https://github.com/owner/rin-plugin-guestbook@v1.0.0
  https://github.com/owner/monorepo/tree/main/packages/my-plugin
"
```

If a plugin lives in a private repository, provide `GITHUB_TOKEN` in the build environment. For local development, point directly to a local directory:

```bash
RIN_PLUGINS="local:./my-plugin" bun run build
```

### Pruning Built-in Plugins (`RIN_BUILTIN_PLUGINS`)

All 15 built-in plugins live in `plugins/*` and are bundled by default. To include only a custom subset at build time, set `RIN_BUILTIN_PLUGINS`:

```bash
RIN_BUILTIN_PLUGINS="auth,entries,media,renderer-jsx,themes" bun run build
```

## Building Your Own Plugin or Theme

If you want to build a plugin or theme yourself, check out the developer guides:

- [Plugin Architecture & Manifest (`rin-plugin.json`)](../plugins/overview.md): Manifest fields, entrypoints, disabling, and purging.
- [Theme Development Guide](../plugins/theme-development.md): Directory layout, required pages, slots, and styling.
- [Feature Plugin Development](../plugins/module-development.md): Server routes, KV storage, MCP tools, and D1 migrations.
- [Admin Console Extensions](../plugins/admin-extensions.md): Declarative CRUD resources and custom Vue extensions.
- [Local Dev, Testing & Publishing](../plugins/testing-and-publishing.md): Developing with `local:` and writing unit tests.

### Minimal Plugin Example

```bash
bun add -D @openrin/plugin-kernel @openrin/contracts @openrin/theme-sdk
```

`rin-plugin.json`:

```json
{
  "manifestVersion": 2,
  "id": "hello-plugin",
  "kind": "plugin",
  "name": "Hello Plugin",
  "version": "1.0.0",
  "entries": {
    "server": "./src/server.ts"
  }
}
```

`src/server.ts`:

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
