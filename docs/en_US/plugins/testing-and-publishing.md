# Testing & Publishing

Use the `local:` prefix to load plugins directly from disk without pushing to GitHub after every change.

## Local Development

Assuming your plugin sits beside the Rin repository at `../my-rin-plugin`:

```bash
# Run local D1 migrations once
bun run db:migrate:local

# Terminal 1: boot Worker with your local plugin (http://localhost:4321)
RIN_PLUGINS="local:../my-rin-plugin" bun run dev

# Terminal 2: boot Admin dev server (http://localhost:4322/admin/)
bun run dev:admin
```

Verify production build and i18n dictionary completeness (see the [OpenRin CLI Guide](/en/sdk/cli) for all commands):

```bash
RIN_PLUGINS="local:../my-rin-plugin" bun run build
openrin check-i18n --cwd ../my-rin-plugin
```

To test a force-enabled plugin, replace `RIN_PLUGINS` with `RIN_FORCE_PLUGINS="local:../my-rin-plugin"`.

## Unit Testing

### Testing Themes (`@openrin/theme-sdk`)

Theme rendering is pure—call `renderHtmlDocument()` directly in `bun test` with no browser or database:

```ts
import { describe, expect, test } from "bun:test";
import { renderHtmlDocument } from "@openrin/jsx";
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

### Testing Server Plugins (`createKernel`)

Mount your server plugin onto `createKernel()` to verify registration and clean `onDispose` teardown:

```ts
import { describe, expect, test } from "bun:test";
import { createKernel } from "@openrin/plugin-kernel";
import myPlugin from "../src/server.ts";

describe("my-plugin", () => {
  test("registers and disposes routes cleanly", async () => {
    let mounted = 0;
    const kernel = createKernel();
    kernel.provide("router", {
      route: () => { mounted++; return () => { mounted--; }; },
      lazy: () => () => {},
      use: () => () => {},
    });
    const handle = kernel.plugin(myPlugin);
    expect(mounted).toBe(1);
    await handle.dispose();
    expect(mounted).toBe(0);
  });
});
```

## Pre-Release Checklist

- `rin.plugin.json` declares `"manifestVersion": 2`.
- Passes `openrin check-i18n`, `openrin check-styles`, and `openrin check-guards` (see [OpenRin CLI Guide](/en/sdk/cli)).
- Themes export `Layout: (props: ThemeLayoutProps) => SsrNode` on `RinTheme`.
- All user-submitted rich text passes through `sanitizeRenderedHtml` (`@openrin/markdown/edge`), and all SVGs pass through `sanitizeSvg` (`@openrin/markdown/edge`).
- Public pages remain statically cacheable; dynamic sections use `<cf-live>`.
- Push to GitHub and tag a release to install via `owner/repo@v1.0.0` or Admin.
