# 本地调试、测试与发布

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

检查生产构建是否通过：

```bash
RIN_PLUGINS="local:../my-rin-plugin" bun run build
```

如果需要测试强制启用的插件，把 `RIN_PLUGINS` 换成 `RIN_FORCE_PLUGINS="local:../my-rin-plugin"` 即可。

## 单元测试

### 测试主题（`@openrin/theme-sdk`）

主题渲染是纯函数，在 `bun test` 里直接调用 `renderHtmlDocument()` 就能测试，不需要启动浏览器或数据库：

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

### 测试服务端插件

服务端逻辑可以直接用 `Router.request()` 测试接口响应，或者挂载到 `createKernel()` 验证注册与禁用清理是否完整。

## 发布前检查

- `rin-plugin.json` 中声明了 `"manifestVersion": 2`。
- 主题在 `RinTheme` 上导出了 `Layout: (props: ThemeLayoutProps) => SsrNode`。
- 所有用户提交的富文本或 SVG 都经过 `sanitizeRenderedHtml`（`@openrin/markdown/edge`）过滤。
- 公开页面保持静态可缓存，需要按请求或按用户动态刷新的局部使用 `<cf-live>`。
- 推送到 GitHub 并打上版本 Tag 后，就可以通过 `owner/repo@v1.0.0` 或管理后台的 GitHub App 安装。
