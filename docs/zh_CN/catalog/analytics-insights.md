# 高级流量洞察

`analytics-insights` 提供访问与评论的时序堆叠图表，支持按总计、页面路径、地区与 IP 四个维度钻取，并内置三级自动滚动压缩以控制 D1 体积。

**插件 ID**：`analytics-insights` · **默认启用**：是 · **后台入口**：内容 → 流量洞察（仅管理员） · **可选绑定**：`analyticsEngine`

- **多维堆叠时序图**：基于原生 HiDPI Canvas 2D 绘制，支持时间范围双月历选择、对数/线性刻度切换与可交互图例。
- **隐私归一化**：路径剥离域名/查询串/语言前缀；IPv6 自动折叠为 `/64` 网段前缀以兼顾隐私与基数收敛。
- **三级自动滚动压缩**：每小时定时任务（`0 * * * *`）+ 后台机会式兜底自动执行 `5m → 1h → 1d` 聚合、字典回收与长尾折叠（`__other__`）。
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

### 管理端 HTTP API（读取需 `analytics:view`，压缩需 `site:manage`）

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/v1/plugins/analytics-insights/timeseries` | 参数 `startAt`、`endAt`（≤ 366 天）、`granularity`、`groupBy`（`metric`\|`page`\|`referer`\|`region`\|`ip`）；每图 Top-24 序列，其余折叠至 `__other__`，按 `page` 分组自动反查文章标题 |
| `GET` | `/api/v1/plugins/analytics-insights/recent` | 游标分页读取 `analytics_events` 原始访问记录（支持 `limit`、`beforeId`、`metric`、`search` 模糊过滤与文章标题反查，禁用缓存） |
| `GET` | `/api/v1/plugins/analytics-insights/storage` | 实时返回 `analytics_rollups` 各层级行数、`analytics_dict` 词条数、`analytics_events` 缓冲与待压缩数、真实估算字节与最近压缩状态 |
| `POST` | `/api/v1/plugins/analytics-insights/compact` | 手动执行一次完整压缩并回传各阶段裁剪行数（跳过 D1 Bookmark，禁用缓存） |

### 紧凑二进制存储与自动压缩

- `analytics_events`：单行写入缓冲（`AUTOINCREMENT` 主键），保留最近 500 条且最多 7 天。
- `analytics_dict`：维度字符串字典（`AUTOINCREMENT` 主键 + `UNIQUE(dim, val)`），支持孤儿词条回收。
- `analytics_rollups`：`WITHOUT ROWID` 表（主键 `(tier, bucket_ts)`），标量 `visits`/`comments` + ULEB128 delta-varint 二进制 `payload` BLOB。
- `wrangler.jsonc` 默认开启 `"triggers": { "crons": ["0 * * * *"] }`（可通过 `WORKER_CRONS=off` 关闭），并在访问与查询请求中内置 30 分钟进程内冷却的 `TASK_QUEUE` 机会式兜底压缩（间隔 ≥ 1 小时才真正执行）。
- 兼容迁移历史 `analytics_buckets` 表并保留零丢失读取。

### 页面级 Meta Beacon 契约

`src/ssr.tsx` 在 `head:extra` 中为非文章页（以及关闭 `analytics` 时的文章页）输出：

```html
<meta name="rin-beacon-url" content="/api/v1/analytics/visit" />
<meta name="rin-beacon-payload" content="{&quot;path&quot;:&quot;/archive&quot;}" />
```

</details>
