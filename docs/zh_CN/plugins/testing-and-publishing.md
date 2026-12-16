# 本地调试、测试与发布

本文介绍如何在本地与 Rin 主工程联调插件、编写自动化单元测试，以及通过 GitHub 发布并集成到生产环境（含 R2 写穿透镜像兼容性检查）。

---

## 本地联调

假设你的插件仓库位于 Rin 仓库同级目录 `../my-rin-plugin`：

1. **执行一次本地 D1 迁移**（首次启动需要）：
   ```bash
   bun run db:migrate:local
   ```
2. **使用 `local:` 协议同步并启动 Worker 与后台**：
   ```bash
   # 终端 1：同步插件并启动本地 Worker (http://localhost:8787)
   RIN_PLUGINS="local:../my-rin-plugin" bun run dev

   # 终端 2：启动管理后台 Vite 开发服务器 (http://localhost:4322)
   bun run dev:admin
   ```
3. **测试锁定模块行为**（可选）：
   ```bash
   RIN_FORCE_PLUGINS="local:../my-rin-plugin" bun run dev
   ```
4. **验证生产构建**：
   ```bash
   RIN_PLUGINS="local:../my-rin-plugin" bun run build
   ```
   构建会自动执行 `fetch-plugins.ts` → 编译 `apps/admin` → 编译 `apps/web`（含客户端资源与 Worker SSR Bundle）。

---

## 编写单元测试

### 1. 测试主题渲染（`@openrin/theme-sdk`）

主题纯函数渲染无需启动浏览器或数据库，直接在 `bun test` 中构造 `ThemeSiteViewModel` 并调用 `renderHtmlDocument()` 即可断言 HTML 输出：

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

### 2. 测试功能模块（`bun:sqlite` 模拟 D1）

功能模块的 `createApiRoutes()`、`apiMiddleware` 与 `onScheduled` 均可通过 `bun:sqlite` 构造内存版 `RinD1Database` 直接测试（无需 Miniflare）：

```ts
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import plugin from "../src/index.ts";

describe("my-module", () => {
  test("handles API routes and scheduled tasks", async () => {
    const sqlite = new Database(":memory:");
    // 初始化所需表结构，包装为 RinD1Database (prepare / batch)
    const routes = plugin.createApiRoutes!();
    const res = await routes.request("/messages", { method: "GET" }, { DB: mockDb });
    expect(res.status).toBe(200);
  });
});
```

---

## 生产与 R2 写穿透镜像兼容性清单

在将插件发布到生产环境前，建议逐项核对以下事项：

- [ ] **无 Node 专属依赖**：已确认运行时入口（`entry` / `meta`）不包含 `node:fs`、`node:child_process` 等导入。
- [ ] **Rocket Loader 兼容**：主题与模块的 `<script>` 标签均使用 `<InlineScript>` 或显式附带 `data-cfasync="false"`，避免 Cloudflare Rocket Loader 破坏 `<script type="module">` 执行。
- [ ] **Favicon 占位**：主题未配置 `siteFavicon` 时输出 `<link rel="icon" href="data:," />`，避免浏览器频繁回退请求 `/favicon.ico`。
- [ ] **R2 镜像同步**：
  - 所有公开写接口应放在 `/api/v1/plugins/<id>/*` 下，以便 `handleApiRequest` 在写成功后自动刷新静态镜像。
  - 若 `onScheduled` 修改了公开页面数据，务必递增 `site_settings` 中的 `cache.epoch` 以触发后台镜像重建。
- [ ] **HTML 清洗**：用户提交并展示的富文本/HTML 已通过 `sanitizeRenderedHtml()` 过滤。

---

## 发布与分发

1. **推送到 GitHub 仓库**：确保仓库根目录（或指定的 Monorepo 子目录）包含完整的 `rin-plugin.json`、`package.json` 与源码。
2. **打语义化版本 Tag（推荐）**：
   ```bash
   git tag v1.0.0 && git push origin v1.0.0
   ```
   用户可通过 `owner/repo@v1.0.0` 锁定版本，或使用 `owner/repo#main` 跟踪主分支。
3. **用户安装方式**：
   - 在 Rin 管理后台 **后台 → 功能模块** 中通过 GitHub App 插件管理器输入 `owner/repo@v1.0.0` 并点击 **立即部署**；
   - 或在仓库 GitHub Actions Variable `RIN_PLUGINS` 中添加该条记录并重新部署。
   - 若为私有插件仓库，在部署环境中配置具备对应仓库读取权限的 `GITHUB_TOKEN`。
