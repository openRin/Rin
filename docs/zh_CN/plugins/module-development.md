# 功能模块与服务端开发

功能模块（`kind: "module"`）可以向 Rin 注入自定义 API 路由、全局 API 中间件、Cron 定时任务、前台导航链接以及 SSR `<head>` / `</body>` 片段。官方演示插件 [`openRin/plugin-demo-mode`](https://github.com/openRin/plugin-demo-mode) 即完整使用了自定义路由、全局写拦截中间件与 Cron 自动重置。

---

## `RinFeatureModulePlugin` 接口契约

模块入口（`rin-plugin.json` 中的 `entry`）默认导出一个实现 `RinFeatureModulePlugin` 的对象：

```ts
export interface RinFeatureModulePlugin {
  id: string;
  name: string;
  description?: string;
  version?: string;
  defaultEnabled?: boolean;
  navItem?: { label: string; path: string };
  createApiRoutes?: () => Router;
  apiMiddleware?: MiddlewareHandler;
  onScheduled?: (ctx: RinPluginScheduledContext) => Promise<void>;
  headHtml?: (ctx: RinPluginHtmlContext) => string;
  bodyEndHtml?: (ctx: RinPluginHtmlContext) => string;
}
```

---

## 注册 API 路由（`createApiRoutes`）

### 挂载规则与权限守卫

- `createApiRoutes()` 返回的 `Router` 会自动挂载到 `/api/v1/plugins/<id>`。
- 未被 `RIN_FORCE_PLUGINS` 锁定的模块，所有子路由都会自动受 `requireFeature("<id>")` 守卫保护；当管理员在后台关闭该模块时，请求会返回 `403 MODULE_DISABLED`。
- 若接口需要管理员登录态，可在路由内读取 `c.get("user")` 或校验权限（公开接口无需额外登录）。

### 使用 `@openrin/contracts/router` 与校验器 `v`

```ts
import { type RinD1Database, type RinFeatureModulePlugin, Router, v } from "@openrin/contracts";

const SignGuestbookSchema = v.object({
  nickname: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(40)),
  message: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(500)),
});

const plugin: RinFeatureModulePlugin = {
  id: "guestbook",
  name: "Guestbook",
  version: "1.0.0",
  defaultEnabled: true,

  createApiRoutes() {
    const app = new Router();

    app.get("/messages", async (c) => {
      const db = (c.env as { DB: RinD1Database }).DB;
      const limit = Math.min(50, Math.max(1, Number(c.req.query("limit")) || 20));
      const res = await db
        .prepare("SELECT id, nickname, message, created_at FROM plugin_guestbook_items ORDER BY id DESC LIMIT ?")
        .bind(limit)
        .all();
      return c.json({ items: res.results ?? [] });
    });

    app.post("/messages", async (c) => {
      const raw = await c.req.json().catch(() => null);
      const parsed = v.safeParse(SignGuestbookSchema, raw);
      if (!parsed.success) {
        return c.json(
          { error: { code: "VALIDATION_ERROR", message: parsed.issues[0]?.message ?? "Invalid input" } },
          400,
        );
      }
      const db = (c.env as { DB: RinD1Database }).DB;
      const now = new Date().toISOString();
      await db
        .prepare("INSERT INTO plugin_guestbook_items (nickname, message, created_at) VALUES (?, ?, ?)")
        .bind(parsed.output.nickname, parsed.output.message, now)
        .run();
      return c.json({ ok: true }, 201);
    });

    return app;
  },
};

export default plugin;
```

常用 `RouterContext` 成员：
- **请求读取**：`c.req.param("id")`、`c.req.query("q")`、`c.req.header("Authorization")`、`c.req.json()`、`c.req.raw`
- **响应返回**：`c.json(data, status)`、`c.text(str, status)`、`c.body(body, status)`、`c.redirect(url, status)`、`c.header(name, val)`
- **Cookie**：`getCookie(c, name)`、`setCookie(c, name, val, opts)`、`deleteCookie(c, name, opts)`（从 `@openrin/contracts/router` 导入）
- **绑定与异步**：`c.env`（含 `DB`、环境变量等）、`c.executionCtx?.waitUntil(...)`

---

## 访问 D1 数据库

在插件中通过 `c.env.DB`（或定时任务参数 `ctx.db`）拿到 `RinD1Database`：

- **表命名规范**：自定义表请使用 `plugin_<id>_*` 前缀，避免与核心表（`entries`、`site_settings`、`users` 等）冲突。
- **幂等建表**：若插件依赖自有表，可在路由或定时任务中执行一次 `CREATE TABLE IF NOT EXISTS ...`（或在模块首次初始化时用模块级 Promise 缓存已建表标记）。
- **读取/更新核心配置**：可通过 `site_settings` 表读取公开设置，但请勿随意覆盖核心密钥；若插件修改了影响公开页面的数据，记得配合递增 `cache.epoch` 或触发写穿透镜像同步。

---

## 全局 API 中间件（`apiMiddleware`）

当插件需要在全局 API 层面拦截或增强请求时，可实现 `apiMiddleware`：

- **执行顺序**：在 `serverTimingMiddleware`、`d1SessionMiddleware`、`dynamicCorsMiddleware`、`resolveAuthMiddleware` 之后执行，先于所有业务路由。
- **按开关生效**：
  - 未锁定的模块：框架会先检查 `site_settings` 中该模块是否处于启用状态，仅在启用时运行 `apiMiddleware`。
  - 通过 `RIN_FORCE_PLUGINS` 锁定的模块：中间件无条件挂载。
- **安全读取请求体**：如果中间件需要检查 JSON 请求体，**必须使用 `await c.req.raw.clone().json()`**，避免消耗原始请求流导致后续路由报错。

示例（参考 `openRin/plugin-demo-mode` 的写保护中间件）：

```ts
import type { MiddlewareHandler } from "@openrin/contracts";

export const demoApiMiddleware: MiddlewareHandler = async (c, next) => {
  if (c.req.method === "GET" || c.req.method === "HEAD" || c.req.method === "OPTIONS") {
    await next();
    return;
  }
  const { pathname } = new URL(c.req.url);
  if (/\/v1\/users(?:\/|$)/.test(pathname)) {
    return c.json(
      { error: { code: "FORBIDDEN", message: "Action disabled in Demo Mode" } },
      403,
    );
  }
  await next();
};
```

---

## Cron 定时任务（`onScheduled`）

在 `wrangler.jsonc`（或 Cloudflare Dashboard Triggers）配置 Cron 触发器后，Worker 每次执行 `scheduled()` 时都会遍历已启用的社区模块并调用 `mod.onScheduled({ db, env, controller, ctx })`：

```ts
async onScheduled({ db, env }) {
  // 1. 执行定时清理或数据同步
  // 2. 如修改了公开页面依赖的 D1 内容，递增 site_settings 中的 cache.epoch
}
```

### 缓存与 R2 镜像联动

当 `onScheduled` 执行前后检测到 D1 中的 `site_settings` `cache.epoch` 数值增大时，`apps/web/src/handlers/background.ts` 会自动：
1. 失效当前 Worker Isolate 的内存缓存；
2. 失效 PoP 边缘缓存（`caches.default`）；
3. 若绑定了 `SITE_BUCKET` 与 `SITE_ORIGIN`，自动执行一次全量 R2 写穿透镜像重建（`syncMirrorFull`）。

---

## 前台 SSR 集成与安全规范

### 导航项与 HTML 注入

- **`navItem`**：设置 `{ label: "Guestbook", path: "/guestbook" }` 后，会在主题导航栏追加对应链接（自动经 `buildLocalizedPath` 处理多语言前缀）。
- **`headHtml(ctx)` / `bodyEndHtml(ctx)`**：接收 `{ siteName, locale, pathname }`，返回注入到 `<head>` 末尾或 `</body>` 前的 HTML 字符串。**注意**：若注入 `<script>`，请务必添加 `data-cfasync="false"` 避免被 Cloudflare Rocket Loader 改写。
- **`styles`**：在 `rin-plugin.json` 中配置 `"styles": "./src/styles.less"` 后，只要该模块处于启用状态，SSR 会自动在 `<head>` 引入打包后的样式文件。

### 安全与限流边界

- 任何经由插件写入并渲染到前台的富文本/HTML，必须调用 `@openrin/markdown/edge` 的 `sanitizeRenderedHtml()`。
- **写操作路径与 R2 镜像**：公开或后台对 `/api/v1/plugins/<id>/*` 发起的写请求（`POST` / `PATCH` / `DELETE`，`analytics-insights` 查询类路径除外）会在响应成功后由 `handleApiRequest` 自动触发 R2 镜像同步。
- **Free Tier 子请求约束**：避免在单次请求或 `waitUntil` 中发起数十个串行外部请求；大批量任务应拆分为前端分片步进或利用 Cloudflare Queues（可选绑定）。
