# Local Dev, Testing & Publishing

This guide covers local development with Rin, automated unit testing for themes and feature modules, R2 Write-Through Mirror compatibility checks, and publishing plugins via GitHub.

---

## Local Development Loop

Assuming your plugin lives next to the Rin repository at `../my-rin-plugin`:

1. **Initialize local D1 schema** (first time only):
   ```bash
   bun run db:migrate:local
   ```
2. **Sync your local plugin and run dev servers**:
   ```bash
   # Terminal 1: sync plugin and start local Worker (http://localhost:8787)
   RIN_PLUGINS="local:../my-rin-plugin" bun run dev

   # Terminal 2: start Admin Vite dev server (http://localhost:4322)
   bun run dev:admin
   ```
3. **Test locked-module behavior** (optional):
   ```bash
   RIN_FORCE_PLUGINS="local:../my-rin-plugin" bun run dev
   ```
4. **Verify production build**:
   ```bash
   RIN_PLUGINS="local:../my-rin-plugin" bun run build
   ```
   This runs `fetch-plugins.ts`, builds `apps/admin`, and builds both the client assets and SSR Worker bundle for `apps/web`.

---

## Writing Unit Tests

### 1. Testing Themes (`@openrin/theme-sdk`)

Theme components are pure synchronous JSX functions. You can test them directly in `bun test` with `renderHtmlDocument()`:

```ts
import { describe, expect, test } from "bun:test";
import { renderHtmlDocument } from "@openrin/theme-sdk";
import theme from "../src/index.ts";

describe("my-theme", () => {
  test("renders Home page with canonical link and slots", async () => {
    const html = await renderHtmlDocument(
      theme.pages.Home({
        model: mockHomeModel,
        slots: { headerActions: null },
        render: { origin: "https://blog.example", pathname: "/" },
      }),
    );
    expect(html).toContain("<html");
    expect(html).toContain('rel="canonical" href="https://blog.example/"');
  });
});
```

### 2. Testing Feature Modules (`bun:sqlite` D1 Shim)

Test `createApiRoutes()`, `apiMiddleware`, and `onScheduled` in `bun test` using an in-memory `bun:sqlite` database wrapped as `RinD1Database` (no Miniflare required):

```ts
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import plugin from "../src/index.ts";

describe("my-module", () => {
  test("handles API routes and scheduled tasks", async () => {
    const sqlite = new Database(":memory:");
    // Create required tables and wrap as RinD1Database (prepare / batch)
    const routes = plugin.createApiRoutes!();
    const res = await routes.request("/messages", { method: "GET" }, { DB: mockDb });
    expect(res.status).toBe(200);
  });
});
```

---

## Production & R2 Mirror Checklist

Before releasing your plugin, verify:

- [ ] **No Node-only APIs**: Runtime entrypoints (`entry` / `meta`) contain zero `node:fs`, `node:child_process`, or native imports.
- [ ] **Rocket Loader Compatibility**: Any `<script>` tags emitted by themes or modules use `<InlineScript>` or include `data-cfasync="false"`.
- [ ] **Favicon Placeholder**: Themes emit `<link rel="icon" href="data:," />` when `site.siteFavicon` is unset so browsers do not fall back to `/favicon.ico`.
- [ ] **R2 Mirror Sync**:
  - Public write mutations live under `/api/v1/plugins/<id>/*` so `handleApiRequest` triggers mirror updates automatically.
  - Scheduled jobs (`onScheduled`) bump `cache.epoch` in `site_settings` whenever public pages change.
- [ ] **HTML Sanitization**: Any user-authored HTML/SVG passes `sanitizeRenderedHtml()`.

---

## Publishing & Distribution

1. **Push to GitHub**: Ensure `rin-plugin.json`, `package.json`, and source files live at the repository root (or monorepo subpath).
2. **Tag a Release (Recommended)**:
   ```bash
   git tag v1.0.0 && git push origin v1.0.0
   ```
   Users can pin `owner/repo@v1.0.0` or track `owner/repo#main`.
3. **How Users Install It**:
   - Add `owner/repo@v1.0.0` in **Admin → Modules** (GitHub App Plugin Manager) and click **Deploy Now**;
   - Or add it to the `RIN_PLUGINS` GitHub Actions Variable and re-deploy.
   - Provide `GITHUB_TOKEN` in the build environment for private repositories.
