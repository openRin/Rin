# Local Dev, Testing & Publishing

Use the `local:` prefix to load a plugin directly from your filesystem while developing, without pushing to GitHub on every edit.

## Local Development

Assuming your plugin lives next to the Rin checkout at `../my-rin-plugin`:

```bash
# Run local D1 migrations once
bun run db:migrate:local

# Terminal 1: sync the local plugin and start the Worker (http://localhost:4321)
RIN_PLUGINS="local:../my-rin-plugin" bun run dev

# Terminal 2: start the Admin Vite dev server (http://localhost:4322/admin/)
bun run dev:admin
```

Verify the full production build:

```bash
RIN_PLUGINS="local:../my-rin-plugin" bun run build
```

If you need to test forced/locked plugin behavior, use `RIN_FORCE_PLUGINS="local:../my-rin-plugin"` instead.

## Unit Testing

### Testing a Theme (`@openrin/theme-sdk`)

Themes are pure functions, so you can test them directly in `bun test` with `renderHtmlDocument()` without a browser or database:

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

Test route handlers directly with `Router.request()`, or mount the plugin on `createKernel()` to verify both behavior and cleanup on disable.

## Release Checklist

- `manifestVersion: 2` is set in `rin-plugin.json`.
- Themes export `Layout: (props: ThemeLayoutProps) => SsrNode`.
- Any user-supplied HTML or SVG passes through `sanitizeRenderedHtml` (`@openrin/markdown/edge`).
- Public pages remain user-agnostic for caching; per-request or per-user dynamic regions use `<cf-live>`.
- Push to GitHub and tag a release so users can install via `owner/repo@v1.0.0` or the Admin GitHub App manager.
