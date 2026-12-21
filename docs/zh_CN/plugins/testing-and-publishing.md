# 调试、测试与发布

使用 `local:` 前缀可以在本地直接加载正在开发的插件，不用每次修改都推送到 GitHub。

## 本地联调

假设你的插件目录在 Rin 仓库同级的 `../my-rin-plugin`：

```bash
# 首次启动先执行一次本地 D1 迁移
bun run db:migrate:local

# 终端 1：加载本地插件并启动 Worker (http://localhost:4321)
RIN_PLUGINS="local:../my-rin-plugin" bun run dev

# 终端 2：启动管理后台开发服务器 (http://localhost:4322/admin/)
bun run dev:admin
```

检查生产构建与多语言词典完整性（更多命令见 [OpenRin CLI 指南](/sdk/cli)）：

```bash
RIN_PLUGINS="local:../my-rin-plugin" bun run build
openrin check-i18n --cwd ../my-rin-plugin
```

如需测试强制启用的插件，把 `RIN_PLUGINS` 换成 `RIN_FORCE_PLUGINS="local:../my-rin-plugin"` 即可。

## 单元测试

### 测试主题（`@openrin/theme-sdk`）

主题渲染是纯函数，在 `bun test` 里直接调用 `renderHtmlDocument()` 即可测试，无需浏览器或数据库：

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

### 测试服务端插件（`createKernel`）

使用 `createKernel()` 验证插件激活与 `onDispose` 清理逻辑：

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

## 发布前检查

- `rin.plugin.json` 中声明了 `"manifestVersion": 2`。
- 通过 `openrin check-i18n`、`openrin check-styles` 与 `openrin check-guards` 检查（详见 [OpenRin CLI 指南](/sdk/cli)）。
- 主题在 `RinTheme` 上导出了 `Layout: (props: ThemeLayoutProps) => SsrNode`。
- 所有用户提交的富文本经过 `sanitizeRenderedHtml`（`@openrin/markdown/edge`）过滤，所有 SVG 经过 `sanitizeSvg`（`@openrin/markdown/edge`）过滤。
- 公开页面保持静态可缓存，局部动态内容使用 `<cf-live>`。
- 推送到 GitHub 并打上版本 Tag 后，即可通过 `owner/repo@v1.0.0` 或管理后台安装。
