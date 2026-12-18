# 基础访问统计

`analytics`（包名 `@openrin/plugin-analytics`）是 Rin 官方内置的隐私优先访问统计插件。它提供轻量级文章浏览量（PV）计数与基于 1024 寄存器 HyperLogLog（HLL）的独立访客（UV）估算，不依赖第三方追踪脚本或 Cookie，并可与 `analytics-insights` 共享同一次 D1 批处理写入以实现时序维度统计。

## 架构与目录结构

插件位于 `plugins/analytics/`，采用服务端、SSR、管理端与迁移四入口拆分：

```text
plugins/analytics/
├── rin.plugin.json
├── package.json
└── src/
    ├── server.ts                         # 服务端入口：注册路由、服务与 MCP 工具
    ├── ssr.tsx                           # SSR 入口：注入 entry 批量查询与 entry:meta 统计插槽
    ├── admin.ts                          # 管理端入口：注册仪表盘总览组件
    ├── migrations.ts                     # D1 表结构迁移（entry_stats）
    ├── server/
    │   ├── routes-public.ts              # 公开接口：GET /stats/:entryId、POST /visit
    │   ├── routes.ts                     # 管理接口：GET /overview（支持插件事件聚合）
    │   ├── hll.ts                        # 10-bit（1024 寄存器）HyperLogLog 实现
    │   └── mcp-tools.ts                  # MCP 工具：get_analytics_overview
    └── admin/
        └── AnalyticsOverviewWidget.vue   # 仪表盘统计卡片与热门文章 Top 10 列表
```

### 运行时协作关系

- **服务端服务**：`server.ts` 声明依赖 `inject: { required: ["router"], optional: ["mcp"] }`，并向内核注册 `analytics` 服务。当检测到可选服务 `analytics-insights-sink`（由 `analytics-insights` 插件提供）且该模块处于启用状态时，`POST /api/v1/analytics/visit` 会在一次 `db.batch()` 中同时更新 `entry_stats` 与 `analytics_buckets`，避免额外 D1 往返。
- **仪表盘扩展事件**：`GET /api/v1/admin/analytics/overview` 在执行 D1 批处理前会串行触发 `analytics:overview-batch` 事件，允许 `comments`、`friends` 等插件追加自己的待审统计 SQL 并回填 `pendingComments` / `pendingFriends`。
- **隐私去重机制**：UV 计算采用 `SHA-256("${ip}|${userAgent}|${YYYY-MM-DD}")` 的前 64 位（10 位桶索引 + 54 位前导零计数）写入 HLL 寄存器，不落库原始 IP 或用户标识。

## 清单与能力声明

`rin.plugin.json` 核心字段如下：

| 字段 | 值 |
| --- | --- |
| `manifestVersion` | `2` |
| `id` | `analytics` |
| `kind` | `plugin` |
| `defaultEnabled` | `true` |
| `ownedTables` | `["entry_stats"]` |
| `server` | `./src/server.ts` |
| `ssr` | `./src/ssr.tsx` |
| `admin` | `./src/admin.ts` |
| `migrations` | `./src/migrations.ts` |
| `serverCapabilities.routes` | `["/v1/analytics", "/v1/admin/analytics"]` |
| `serverCapabilities.services` | `["mcp"]` |

## HTTP API、MCP 与 Beacon 契约

### HTTP 路由

| 方法与路径 | 权限 / 限流 | 说明 |
| --- | --- | --- |
| `GET /api/v1/analytics/stats/:entryId` | 公开，`Cache-Control: no-store` | 查询指定已发布文章的 `{ entryId, pv, uv }`。 |
| `POST /api/v1/analytics/visit` | 公开，限流 `analytics:visit`（120 次 / 60 秒） | 上报页面访问。传入 `{ entryId, path? }` 时原子递增 `entry_stats` 并返回最新 `{ entryId, pv, uv }`；仅传入 `{ path }` 时转发至 `analytics-insights-sink` 并返回 `{ ok: true }`。 |
| `GET /api/v1/admin/analytics/overview` | `site:manage` | 返回站点总 PV、文章总数/已发布数、待审评论/友链数以及按 PV 降序的 Top 10 文章列表。 |

> `POST /api/v1/analytics/visit` 会检查 `site_settings` 中的 `modules.states` 及环境变量 `RIN_FORCE_PLUGINS`；若模块已关闭则返回 `403 MODULE_DISABLED`。响应头附加 `X-Rin-Cache-Scope: none` 与 `Cache-Control: no-store`。

### MCP 工具

| 工具名 | 权限 | 变更性 | 说明 |
| --- | --- | --- | --- |
| `get_analytics_overview` | `site:manage` | 只读（`mutating: false`） | 代理调用 `/v1/admin/analytics/overview`，供 AI 客户端获取站点 PV/UV 总览。 |

### SSR 与通用前端 Beacon 契约

`src/ssr.tsx` 注册了两个 SSR 钩子：

1. `ssr.extendPageBatch("entry", ...)`：在渲染文章页时将 `SELECT entry_id, pv, hll_data FROM entry_stats` 并入页面首屏 D1 批处理，写入 `state.stats`，确保 SSR HTML 直接带出初始 PV/UV。
2. `ssr.addSlot("entry:meta", ...)`：向文章元信息区域输出带 `needsEnhancer: true` 的 DOM 节点，使用 `@openrin/web-host` 客户端增强器（`enhancer.js`）定义的**通用元素级 Beacon 契约**：

```html
<span
  data-rin-beacon-url="/api/v1/analytics/visit"
  data-rin-beacon-payload='{"entryId":42}'
  data-rin-beacon-template="· __PV__ 次阅读 · __UV__ 位访客"
>
  · 128 次阅读 · 94 位访客
</span>
```

**通用 Beacon 契约行为（`web-host/client/enhancer.js`）**：

- 当页面进入可见状态（`runWhenVisible`）时，增强器扫描所有 `[data-rin-beacon-url]` 元素。
- 合并 `{ path: window.location.pathname }` 与 `data-rin-beacon-payload` JSON，以 `POST` + `keepalive: true` 发送至 `data-rin-beacon-url`。
- 若响应 JSON 中包含标量字段且元素声明了 `data-rin-beacon-template`，则将模板中的 `__<KEY>__`（如 `__PV__`、`__UV__`）替换为最新返回值并原地更新 `textContent`。
- 若页面不存在任何 `[data-rin-beacon-url]` 元素，增强器才会回退发送 `<meta name="rin-beacon-url">`（供 `analytics-insights` 记录非文章页访问），从而避免同一页面重复上报。

## 数据库表与迁移

迁移文件：`src/migrations.ts`（`0001_init_analytics.sql`）。

### `entry_stats`

| 列名 | 类型与约束 | 说明 |
| --- | --- | --- |
| `entry_id` | `INTEGER PRIMARY KEY NOT NULL REFERENCES entries(id) ON DELETE CASCADE` | 关联文章 ID，文章删除时级联清理。 |
| `pv` | `INTEGER DEFAULT 0 NOT NULL` | 累计浏览量（写时采用 `pv = entry_stats.pv + 1` 原子递增）。 |
| `hll_data` | `TEXT DEFAULT '' NOT NULL` | Base64 编码的 1024 字节 HyperLogLog 寄存器数组（$p = 10, m = 1024$，小基数自动切换 Linear Counting）。 |
| `updated_at` | `TEXT NOT NULL` | ISO-8601 UTC 最近更新时间。 |

## 配置与二次开发扩展

### 启用与强制锁定

插件默认启用（`defaultEnabled: true`），可在管理后台「模块管理」中开关，或在 `wrangler.jsonc` / 环境变量中配置 `RIN_FORCE_PLUGINS="analytics"` 强制锁定。

### 向仪表盘总览追加聚合指标

其他插件可在服务端监听 `analytics:overview-batch` 事件，将额外 SQL 语句加入同一次 D1 批处理：

```ts
ctx.on("analytics:overview-batch", ({ db, statements, applyResults }) => {
  statements.push(
    db.prepare("SELECT COUNT(*) AS cnt FROM comments WHERE status = 'pending'"),
  );
  applyResults.push((results, offset) => {
    const row = results[offset]?.results?.[0] as { cnt?: number } | undefined;
    return { pendingComments: Number(row?.cnt ?? 0), consumed: 1 };
  });
});
```

### 在自定义主题或插件中复用 Beacon 契约

只要你的主题模板渲染了 `entry:meta` 插槽，即可自动获得 PV/UV 显示与客户端刷新。若自定义插件需要上报其他统计端点，可直接输出 `data-rin-beacon-url`、`data-rin-beacon-payload` 与 `data-rin-beacon-template` 属性，无需额外编写客户端脚本。
