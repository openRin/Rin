# @openrin/contracts

Typed API contracts, zero-dependency Micro-Validator (`v`), Micro-Fetch `Router`, and v2 Plugin Manifest schemas (`manifestVersion: 2`) for Rin plugins and themes.

## Install

```bash
bun add -D @openrin/contracts @openrin/plugin-kernel
```

## Entrypoints

- `@openrin/contracts` — Full DTOs, Zod-like Micro-Validator (`v`), and `RinPluginManifestSchema` (`manifestVersion: 2`).
- `@openrin/contracts/lite` — Lightweight TypeScript interfaces (`ThemeMetadata`, `FeatureManifest`, `PluginRuntimeInfoDTO`, etc.) with zero runtime weight.
- `@openrin/contracts/router` — Zero-dependency edge `Router` with `useDisposable` / `routeDisposable` / `lazyDisposable`.

## Example (Plugin v2 Server Entry)

```ts
import { Router } from "@openrin/contracts/router";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";

export default defineServerPlugin({
  id: "hello",
  inject: ["server"],
  apply(ctx) {
    const server = ctx.require("server");
    const app = new Router();
    app.get("/ping", (c) => c.json({ ok: true }));
    ctx.onDispose(server.mountRoutes("/api/v1/plugins/hello", app));
  },
});
```
