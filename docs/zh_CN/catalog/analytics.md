# 基础访问统计

`analytics` 提供免 Cookie、无第三方脚本的隐私优先文章浏览量（PV）计数与独立访客（UV）估算。

**插件 ID**：`analytics` · **默认启用**：是 · **后台入口**：仪表盘总览卡片 · **可选绑定**：`rateLimiter`

- **隐私优先去重**：仅将 `SHA-256(ip | userAgent | YYYY-MM-DD)` 写入 HyperLogLog 寄存器，不存储原始 IP 或追踪 Cookie。
- **首屏直出 + 静默刷新**：SSR 直接渲染当前 PV/UV，页面可见后由轻量 Beacon 异步上报并原地刷新数字。
- **单批次协同**：当 `analytics-insights` 同时启用时，单次 `db.batch()` 同步更新文章统计与时序桶表，无额外 D1 往返。


## 界面预览

![后台概览仪表盘展示站点访问与内容统计](/screenshots/admin-dashboard.webp)

## 后台使用与隐私说明

- 启用后自动在 **管理后台 → 仪表盘** 显示全站总 PV、文章数、待审评论/友链数以及热门文章 **Top 10** 列表。
- 文章页只要主题渲染了 `entry:meta` 插槽，即会自动显示阅读量与访客数。
- 如需锁定开启，可在环境变量中设置 `RIN_FORCE_PLUGINS="analytics"`；在 **管理后台 → 功能模块** 中关闭后，上报接口会立即返回 `403 MODULE_DISABLED`。

<details>
<summary>开发者参考（API、MCP、HLL 实现与 Beacon 契约）</summary>

### 能力与协作

- 入口：`server`、`ssr`、`admin`、`migrations`（`ownedTables: ["entry_stats"]`）
- 缓存安全：公开上报接口使用 `@openrin/server/cache-scope` 的 `setCacheScope(c, "none")` 与 `skipD1Bookmark(c)`，绝不影响公开页面缓存。
- 可选协作：检测到 `analytics-insights-sink` 服务时，在单次 `db.batch()` 内同时写入 `analytics_buckets`。
- 扩展事件：`GET /api/v1/admin/analytics/overview` 串行触发 `analytics:overview-batch`，供 `comments`、`friends` 等插件追加待审统计 SQL。

### HTTP API 与 MCP

| 类型 | 路径 / 工具 | 权限 / 限流 | 说明 |
| :--- | :--- | :--- | :--- |
| HTTP | `GET /api/v1/analytics/stats/:entryId` | 公开，`no-store` | 查询 `{ entryId, pv, uv }` |
| HTTP | `POST /api/v1/analytics/visit` | 公开（120 次/60s） | 传入 `{ entryId, path? }` 递增 `entry_stats`；仅传 `{ path }` 时转发至 `analytics-insights-sink` |
| HTTP | `GET /api/v1/admin/analytics/overview` | `site:manage` | 返回站点总览与 Top 10 热门文章 |
| MCP | `get_analytics_overview` | `site:manage`（只读） | 获取站点 PV/UV 与待审汇总 |

### 数据库表（`0001_init_analytics.sql`）

- `entry_stats`：`entry_id`（主键，外键级联删除）、`pv`（原子递增）、`hll_data`（Base64 编码的 **1024 字节** HyperLogLog 寄存器，$p = 10, m = 1024$，小基数自动切换 Linear Counting）、`updated_at`。

### 通用元素级 Beacon 契约

`ssr.addSlot("entry:meta")` 输出带 `needsEnhancer: true` 的节点，由 `@openrin/web-host` 的 `enhancer.js` 在页面可见时发送 `POST` + `keepalive: true` 并替换模板占位符：

```html
<span
  data-rin-beacon-url="/api/v1/analytics/visit"
  data-rin-beacon-payload='{"entryId":42}'
  data-rin-beacon-template="· __PV__ 次阅读 · __UV__ 位访客"
>
  · 128 次阅读 · 94 位访客
</span>
```

若页面存在任意 `[data-rin-beacon-url]` 元素，`enhancer.js` 会跳过 `<meta name="rin-beacon-url">` 以防重复上报。

</details>
