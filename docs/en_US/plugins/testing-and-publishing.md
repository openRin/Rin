# Testing, Debugging & Publishing

Use the `local:` spec to develop and test plugins directly inside your Rin workspace without pushing to GitHub on every edit.

---

## 1. Local Development

Assuming your plugin repo lives at `../my-rin-plugin`:

```bash
# 1. Run local D1 migrations (first time)
bun run db:migrate:local

# 2. Terminal 1: sync plugin and start Worker (http://localhost:4321)
RIN_PLUGINS="local:../my-rin-plugin" bun run dev

# 3. Terminal 2: start Admin Vite dev server (http://localhost:4322/admin/)
bun run dev:admin
```

Verify the full production bundle:

```bash
RIN_PLUGINS="local:../my-rin-plugin" bun run build
```

> [!TIP]
> Need to test forced/locked behavior? Swap `RIN_PLUGINS` for `RIN_FORCE_PLUGINS="local:../my-rin-plugin"`.

---

## 2. Writing Unit Tests

### Testing a Theme (`@openrin/theme-sdk`)

Themes are pure functions—no browser or database needed in `bun test`:

```ts
import { describe, expect, test } from "bun:test";
import { renderHtmlDocument } from "@openrin/theme-sdk";
import theme from "../src/index.ts";

describe("my-theme", () => {
  test("renders Home page with canonical link", async () => {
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

### Testing a Server Plugin

Test route handlers directly with `Router.request()` or mount your plugin on `createKernel()` to verify both behavior and `Dispose` cleanup in milliseconds.

---

## 3. Release Checklist

- **`manifestVersion: 2`** is set in `rin-plugin.json`.
- **Theme `Layout`** is exported on `RinTheme` (`Layout: (props: ThemeLayoutProps) => SsrNode`).
- **XSS Safety**: Any user-supplied HTML or SVG passes through `sanitizeRenderedHtml` (`@openrin/markdown/edge`).
- **R2 Mirror Friendly**: Static pages stay user-agnostic; use `<cf-live>` for dynamic per-request or per-user blocks.
- **Tag & Publish**: Push to GitHub so users can install via `owner/repo@v1.0.0` or the Admin GitHub App manager.
