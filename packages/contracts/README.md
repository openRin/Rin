# @openrin/contracts

Typed API contracts, zero-dependency Micro-Validator (`v`), and Micro-Fetch `Router` for Rin themes and community feature modules.

## Install

```bash
bun add -D @openrin/contracts
```

## Entrypoints

- `@openrin/contracts` — Full DTOs, schemas, plugin manifests, and Micro-Validator (`v`).
- `@openrin/contracts/lite` — Lightweight TypeScript interfaces (`ThemeMetadata`, `FeatureManifest`, etc.) with zero runtime weight.
- `@openrin/contracts/router` — Zero-dependency edge `Router` for community feature modules (`createApiRoutes`).

## Example

```ts
import { Router } from "@openrin/contracts/router";
import type { RinFeatureModulePlugin } from "@openrin/contracts";

const plugin: RinFeatureModulePlugin = {
  id: "hello",
  name: "Hello",
  createApiRoutes() {
    const app = new Router();
    app.get("/ping", (c) => c.json({ ok: true }));
    return app;
  },
};

export default plugin;
```
