# 高级流量洞察

`analytics-insights` 提供访问与评论的时序堆叠图表，支持按总计、页面路径、地区与 IP 四个维度钻取，并内置三级自动滚动压缩以控制 D1 体积。

**插件 ID**：`analytics-insights` · **默认启用**：是 · **后台入口**：内容 → 流量洞察（仅管理员） · **可选绑定**：`analyticsEngine`

- **多维堆叠时序图**：基于原生 HiDPI Canvas 2D 绘制，支持时间范围双月历选择、对数/线性刻度切换与可交互图例。
- **隐私归一化**：路径剥离域名/查询串/语言前缀；IPv6 自动折叠为 `/64` 网段前缀以兼顾隐私与基数收敛。
- **三级自动滚动压缩**：Cron 定时执行 `5m → 1h → 1d` 聚合与长尾折叠（`__other__`），将总行数控制在可控上限内。
- **可独立开关**：关闭 `analytics` 而保留本插件时，文章页仍会自动通过 Meta Beacon 上报全站访问。


## 界面预览

![后台数据洞察：访问趋势图、时间范围与多维度切换](/screenshots/plugin-analytics-insights-admin.webp)

## 后台使用

1. 前往 **管理后台 → 流量洞察**（`/insights`）。
2. 使用顶部控制栏切换时间范围（最长 366 天）、粒度（`auto` / `5m` / `1h` / `6h` / `1d`）以及分组维度（`总计` / `页面` / `地区` / `IP`）。
3. 底部存储统计面板显示各层级行数与估算占用，也可点击 **立即压缩** 手动触发分层聚合。

> 绑定 Cloudflare Workers Analytics Engine 后，写入事件会自动双写至 Analytics Engine（同时复用 `@openrin/server/cache-scope` 避免上报干扰缓存）。

<details>
<summary>开发者参考（API、三级压缩策略、表结构与 Meta Beacon）</summary>

### 能力与入口

- 入口：`server`、`ssr`、`admin`、`migrations`（`ownedTables: ["analytics_buckets"]`）
- 服务与事件：注册 `analytics-insights-sink`；监听 `comment:after-create` 记录评论指标；注册 Cron `analytics-insights:compact`
- 依赖：`inject: { required: ["router", "cron"], optional: ["analytics"] }`

### 管理端 HTTP API（需 `site:manage`）

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/v1/plugins/analytics-insights/timeseries` | 参数 `startAt`、`endAt`（≤ 366 天）、`granularity`、`groupBy`（`metric`\|`page`\|`region`\|`ip`）；每图 Top-24 序列，其余折叠至 `__other__`，按 `page` 分组自动反查文章标题 |
| `GET` | `/api/v1/plugins/analytics-insights/storage` | 返回各层级行数、估算字节（约 48 B/行）与最近压缩状态 |
| `POST` | `/api/v1/plugins/analytics-insights/compact` | 手动执行一次完整压缩并回传各阶段裁剪行数 |

### 三级滚动保留策略

| 层级（`tier`） | 步长 | 保留时长 | 每桶基数上限（`PAGE` / `IP`） |
| :--- | :--- | :--- | :--- |
| `0`（`FINE_5M`） | 300 秒（5 分钟） | 48 小时 | 40（超出归入 `__other__`） |
| `1`（`HOURLY_1H`） | 3600 秒（1 小时） | 30 天 | 60（超出归入 `__other__`） |
| `2`（`DAILY_1D`） | 86400 秒（1 天） | 365 天 | 80（超出归入 `__other__`） |

总行数超过 `MAX_TOTAL_ROWS`（`100_000`）时，自动收紧 `IP` 每桶上限至 `20` 并从旧到新裁剪日级 `IP` 溢出记录。压缩状态持久化在 `site_settings` 键 `analytics.insights.state`。

### 数据库表（`0001_init_analytics_insights.sql`）

- `analytics_buckets`：复合主键 `(tier, dimension, bucket_ts, metric, dim_key)`，列含 `count`（`ON CONFLICT ... DO UPDATE` 原子累加）。
  - `dimension`：`0` = `TOTAL`、`1` = `PAGE`、`2` = `REGION`、`3` = `IP`
  - `metric`：`0` = `VISIT`、`1` = `COMMENT`

### 页面级 Meta Beacon 契约

`src/ssr.tsx` 在 `head:extra` 中为非文章页（以及关闭 `analytics` 时的文章页）输出：

```html
<meta name="rin-beacon-url" content="/api/v1/analytics/visit" />
<meta name="rin-beacon-payload" content="{&quot;path&quot;:&quot;/archive&quot;}" />
```

</details>
