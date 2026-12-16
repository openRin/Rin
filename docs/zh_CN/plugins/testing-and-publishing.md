# 本地调试、测试与发布

用 `local:` 协议就能在本地直接把插件挂载进 Rin 联调，无需反复推 GitHub。

---

## 1. 本地联调

假设插件位于 Rin 同级目录 `../my-rin-plugin`：

```bash
# 1. 首次启动先执行一次本地 D1 迁移
bun run db:migrate:local

# 2. 终端 1：同步本地插件并启动 Worker (http://localhost:4321)
RIN_PLUGINS="local:../my-rin-plugin" bun run dev

# 3. 终端 2：启动管理后台 Vite 开发服务器 (http://localhost:4322/admin/)
bun run dev:admin
```

验证生产打包是否正常：

```bash
RIN_PLUGINS="local:../my-rin-plugin" bun run build
```

> [!TIP]
> 想测试强制锁定模式？把 `RIN_PLUGINS` 换成 `RIN_FORCE_PLUGINS="local:../my-rin-plugin"` 即可。

---

## 2. 编写单元测试

### 测试主题渲染（`@openrin/theme-sdk`）

主题纯函数无需启动浏览器或数据库，直接在 `bun test` 中调用 `renderHtmlDocument()` 断言输出：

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

### 测试服务端插件（`@openrin/plugin-kernel`）

使用 `createKernel()` + `Router` 或直接测试路由处理器即可在毫秒级完成接口与清理逻辑验证。

---

## 3. 发布前检查清单

- **manifestVersion**：`rin-plugin.json` 中已声明 `"manifestVersion": 2`。
- **主题 Layout**：主题已导出 `Layout: (props: ThemeLayoutProps) => SsrNode`。
- **HTML 安全**：任何用户提交的富文本或 SVG 均已通过 `sanitizeRenderedHtml`（`@openrin/markdown/edge`）过滤。
- **R2 镜像兼容**：公开页面不包含会破坏静态缓存的用户私有状态；需要动态刷新的局部请使用 `<cf-live>`。
- **打 Tag 发布**：推到 GitHub 后，用户即可通过 `owner/repo@v1.0.0` 或后台 GitHub App 一键安装。
