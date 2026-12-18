# 高级流量洞察

`analytics-insights`（包名 `@openrin/plugin-analytics-insights`）是 Rin 官方的时序流量与评论洞察插件。它通过单张聚合桶表 `analytics_buckets` 记录全站访问量与评论量，支持按总计、页面路径、地理区域、IP 四个维度分组查看堆叠时序图，并内置三级时间滚动压缩与基数折叠机制，将 D1 存储体积稳定控制在可控上限内。

## 架构与目录结构

插件位于 `plugins/analytics-insights/`：

```text
plugins/analytics-insights/
├── rin.plugin.json
├── package.json
└── src/
    ├── server.ts                         # 服务端入口：提供 visit sink、管理接口、Cron 压缩与评论事件监听
    ├── ssr.tsx                           # SSR 入口：为非文章页注入 meta beacon
    ├── admin.ts                          # 管理端入口：注册 /insights 路由与侧边栏导航
    ├── migrations.ts                     # D1 表结构迁移（analytics_buckets）
    ├── core/
    │   ├── constants.ts                  # 层级、维度、指标枚举与保留/基数上限常量
    │   ├── collector.ts                  # IP/区域/路径归一化、D1 写入语句构建、Analytics Engine 双写
    │   ├── compactor.ts                  # 5m → 1h → 1d 分层聚合、长尾折叠与溢出清理
    │   ├── compactor-stats.ts            # 存储行数估算与压缩状态持久化
    │   └── index.ts                      # Core 模块统一导出
    ├── server/
    │   ├── routes.ts                     # /v1/plugins/analytics-insights/* 管理路由
    │   └── query.ts                      # 自适应粒度选择、Top-24 序列聚合与文章标题反查
    └── admin/
        ├── AnalyticsInsightsPage.vue     # 洞察主页面
        ├── AnalyticsInsightsPanel.vue    # 图表控制栏与存储统计面板
        ├── DashboardChartCard.vue        # Canvas 2D 堆叠柱状图卡片与悬浮提示
        ├── DashboardChartLegend.vue      # 可交互图例组件
        ├── TimeRangeControl.vue          # 预设/自定义时间范围切换
        ├── DualCalendarPicker.vue        # 双月历范围选择器
        ├── use-canvas-chart.ts           # HiDPI Canvas 生命周期、指针命中检测与主题同步
        ├── chart-scale.ts                # 调色板、线性/对数刻度计算与提示数据构建
        ├── chart-layout.ts               # 堆叠/分组柱体几何布局、坐标轴抽稀与命中检测
        ├── chart-draw.ts                 # Canvas 2D 渲染器
        ├── chart-legend.ts               # 图例格式化工具
        ├── api.ts                        # 管理端 API 客户端
        └── model.ts                      # 前端类型与状态模型
```

### 核心数据流

1. **写入链路**：
   - 文章页访问：`analytics` 插件的 `POST /api/v1/analytics/visit` 调用本插件注册的 `analytics-insights-sink` 服务，在同一次 D1 `batch` 中向 `analytics_buckets` 写入 4 条 `tier = 0`（5 分钟桶）增量记录（`TOTAL`、`PAGE`、`REGION`、`IP`）。
   - 非文章页访问：`src/ssr.tsx` 注入 `<meta name="rin-beacon-url">` 与 `<meta name="rin-beacon-payload">`，前端增强器上报至 `POST /api/v1/analytics/visit`（不含 `entryId`），由 `sink.recordVisit` 直接入桶。
   - 评论事件：`server.ts` 监听 `comment:after-create` 事件，以 `METRIC.COMMENT`（`1`）记录评论时序数据。
   - 可选双写：若 Worker 绑定了 Cloudflare Workers Analytics Engine，`prepareAnalyticsEventStatement` 会自动调用 `writeAnalyticsEnginePoint` 同步写入数据点。
2. **数据归一化（`core/collector.ts`）**：
   - **路径**：移除域名、查询串、哈希与多语言前缀（`SUPPORTED_LOCALES`），截断至 96 字符。
   - **地理区域**：优先读取 Cloudflare `request.cf.country` / `cf-ipcountry` 与 `regionCode` / `region`，生成 `COUNTRY` 或 `COUNTRY:REGION`（`T1` 归一化为 `TOR`，`XX` 归为 `unknown`）。
   - **IP**：去除端口与 IPv4 映射前缀 `::ffff:`；IPv6 统一折叠为 `/64` 网段前缀（如 `2001:db8:0:1::/64`）以兼顾隐私与基数收敛。

## 清单与能力声明

| 字段 | 值 |
| --- | --- |
| `manifestVersion` | `2` |
| `id` | `analytics-insights` |
| `kind` | `plugin` |
| `defaultEnabled` | `true` |
| `ownedTables` | `["analytics_buckets"]` |
| `server` | `./src/server.ts` |
| `ssr` | `./src/ssr.tsx` |
| `admin` | `./src/admin.ts` |
| `migrations` | `./src/migrations.ts` |
| `serverCapabilities.routes` | `["/v1/plugins/analytics-insights", "/v1/analytics"]` |
| `serverCapabilities.events` | `["comment:after-create"]` |
| `serverCapabilities.services` | `["cron"]` |

服务端依赖声明：`inject: { required: ["router", "cron"], optional: ["analytics"] }`。

## HTTP API、Cron、事件与 Beacon 契约

### 管理端 HTTP API

所有端点均挂载于 `/api/v1/plugins/analytics-insights`，要求 `site:manage` 权限：

| 方法与路径 | 查询参数 / 说明 |
| --- | --- |
| `GET /api/v1/plugins/analytics-insights/timeseries` | 参数：`startAt`（Unix 秒）、`endAt`（Unix 秒，跨度最大 366 天）、`granularity`（`auto` \| `5m` \| `1h` \| `6h` \| `1d`，默认 `auto`）、`groupBy`（`metric` \| `page` \| `region` \| `ip`，默认 `metric`）。返回 `timestamps`、`visits` 与 `comments` 堆叠序列（每图最多 24 条独立序列，其余合并进 `__other__`）及存储统计。按 `page` 分组时会自动批量反查 `entry_translations` 标题。 |
| `GET /api/v1/plugins/analytics-insights/storage` | 返回各层级行数、估算字节数（约 48 字节/行）与最近一次压缩时间及裁剪行数。 |
| `POST /api/v1/plugins/analytics-insights/compact` | 手动触发一次完整分层压缩，返回 `{ ok, rolled5mTo1h, rolled1hTo1d, prunedExpired, foldedTailRows, prunedOverflowRows, storage }`。 |

### Cron 定时压缩与分层保留策略

`server.ts` 注册了定时任务 `analytics-insights:compact`（默认随 Worker Cron 触发），并结合单次 D1 批处理执行以下策略：

| 层级（`tier`） | 步长 | 保留时长 | 每桶基数上限（`PAGE` / `IP`） |
| --- | --- | --- | --- |
| `0`（`FINE_5M`） | 300 秒（5 分钟） | 48 小时 | 40（超出归入 `__other__`） |
| `1`（`HOURLY_1H`） | 3600 秒（1 小时） | 30 天 | 60（超出归入 `__other__`） |
| `2`（`DAILY_1D`） | 86400 秒（1 天） | 365 天 | 80（超出归入 `__other__`） |

当总行数超过 `MAX_TOTAL_ROWS`（`100_000` 行）时，压缩器会自动收紧 `IP` 维度每桶上限至 `TIGHT_IP_CAP`（`20`）并按时间由旧到新裁剪日级 `IP` 溢出记录。压缩状态保存在 `site_settings` 键 `analytics.insights.state`。

### 页面级 Meta Beacon 契约

`src/ssr.tsx` 注册了 `head:extra` 插槽：

- 在 `not_found` 页面，以及「文章页且 `analytics` 模块已开启」时返回 `null`（文章页由 `analytics` 插件的元素级 `data-rin-beacon-url` 携带 `entryId` 统一上报）。
- 在首页、归档、标签、随笔、友链等其余页面输出：

```html
<meta name="rin-beacon-url" content="/api/v1/analytics/visit" />
<meta name="rin-beacon-payload" content="{&quot;path&quot;:&quot;/archive&quot;}" />
```

`@openrin/web-host` 的 `enhancer.js` 在未发现任何 `[data-rin-beacon-url]` 元素时，会读取 `meta[name="rin-beacon-url"]` 与 `meta[name="rin-beacon-payload"]` 并使用 `fetch(..., { method: "POST", keepalive: true })` 上报。

## 数据库表与迁移

迁移文件：`src/migrations.ts`（`0001_init_analytics_insights.sql`）。

### `analytics_buckets`

| 列名 | 类型与约束 | 说明 |
| --- | --- | --- |
| `tier` | `INTEGER NOT NULL` | 层级：`0` = 5 分钟，`1` = 1 小时，`2` = 1 天。 |
| `dimension` | `INTEGER NOT NULL` | 维度：`0` = `TOTAL`，`1` = `PAGE`，`2` = `REGION`，`3` = `IP`。 |
| `bucket_ts` | `INTEGER NOT NULL` | 向下对齐至对应层步长的 Unix 秒时间戳。 |
| `metric` | `INTEGER NOT NULL` | 指标：`0` = `VISIT`，`1` = `COMMENT`。 |
| `dim_key` | `TEXT NOT NULL` | 维度键值（如 `"all"`、`"/post/hello"`、`"JP:13"`、`__other__`）。 |
| `count` | `INTEGER NOT NULL DEFAULT 0` | 桶内累加计数。 |

复合主键：`PRIMARY KEY (tier, dimension, bucket_ts, metric, dim_key)`，所有写入均通过 `ON CONFLICT ... DO UPDATE SET count = analytics_buckets.count + excluded.count` 保证幂等累加。

## 配置与扩展说明

- **模块开关**：默认启用（`defaultEnabled: true`）。支持与 `analytics` 独立开关；关闭 `analytics` 而保留 `analytics-insights` 时，文章页也会回退为 `meta[name="rin-beacon-url"]` 上报全站访问。
- **管理后台入口**：在管理端「内容」分区新增 `/insights` 路由（仅管理员可见）。
- **扩展自定义事件统计**：其他服务端插件可在自定义事件中直接复用 `recordAnalyticsEvent` 或通过 `analytics-insights-sink` 服务写入访问事件，也可在 `analytics-insights` 源码中扩展新的 `METRIC` 编码。
