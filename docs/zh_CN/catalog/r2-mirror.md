# 静态页面加速

`r2-mirror`（包名 `@openrin/plugin-r2-mirror`）是 Rin 的静态页面加速与缓存头配置插件。当 Worker 绑定了静态缓存存储桶（`SITE_BUCKET`）时，它会将公开 SSR 页面、RSS/Atom/JSON Feed、`sitemap.xml` 与 `robots.txt` 预渲染为静态 HTML 对象写入 Cloudflare R2，实现静态站级访问速度与近零数据库读取；当内容发生变更时，结合 `TASK_QUEUE` 分片异步重渲染受影响页面，并可选自动清除 Cloudflare Zone 边缘缓存。

## 架构与目录结构

插件位于 `plugins/r2-mirror/`，通过 `package.json` 导出 `./types`、`./mirror` 与 `./mirror-hooks` 供站点根部 `worker-hooks.ts` 接入 `@openrin/web-host` 生命周期：

```text
plugins/r2-mirror/
├── rin.plugin.json
├── package.json
└── src/
    ├── server.ts                            # 服务端入口：/v1/admin/mirror、/v1/mirror 路由与 r2Cache 设置区注册
    ├── admin.ts                             # 管理端入口：设置卡片、右下角浮动重建提示与响应头拦截
    ├── server/
    │   ├── routes.ts                        # 管理接口（GET /status、POST /sync）与部署刷新接口（POST /v1/mirror/deploy-refresh）
    │   ├── mirror.ts                        # 静态页面缓存同步逻辑重导出
    │   ├── mirror-hooks.ts                  # Worker 生命周期钩子：onApiKernelInit / onAfterApiMutation / onQueueBatch
    │   ├── mirror-queue.ts                  # mirror:sync 队列去重与合并分发
    │   └── types.ts                         # MirrorSyncHandler 类型定义
    ├── mirror/
    │   ├── paths.ts                         # 路由到 R2 Key 映射、变更范围分类器与 Purge URL 生成
    │   ├── plan.ts                          # 增量/全量同步计划生成（含多语言路径展开）
    │   ├── render.ts                        # 批量内部 SSR 渲染并写入 R2
    │   ├── storage.ts                       # 清单/进度/脏标记读写、D1 Bookmark 会话与 Zone Purge
    │   ├── sync-chunked.ts                  # Queue 并行扇出分片渲染状态机（sendBatch 扇出 + 独立 chunk 回执 + 原子锁）
    │   ├── sync-chunked-finalize.ts         # 分片汇总、批量清理旧 Key、写入清单与 Zone Purge 终结器
    │   ├── sync-direct.ts                   # 直连同步逻辑
    │   └── types.ts                         # 清单、进度、脏标记、部署 Nonce 键名与批大小常量
    ├── deploy/
    │   ├── deploy-hooks.ts                  # prepareConfig / postDeploy 部署钩子（0 R2 资源上传 + 哈希变更自动刷新）
    │   ├── sync-r2-mirror.ts                # 5 条 Worker 路由（/api/*、/blob/*、/assets/*、/fonts/*、/admin/*）与桶隔离校验
    │   ├── lib-r2-deploy-refresh.ts         # 客户端资源 SHA-256 指纹与一次性 Nonce 自动刷新触发器
    │   ├── lib-r2-zone-rules.ts             # Zone 转换规则（2 条 HTML 重写）与 R2 缓存规则（排除静态资源前缀）
    │   ├── lib-r2-zone-ops.ts               # 引导跳转页写入与 Zone URL Purge
    │   └── cf-r2-mirror-api.ts              # R2 桶、自定义域名与 Zone 解析 API
    └── admin/
        ├── SiteMirrorSettingsSection.vue    # 管理后台「静态页面加速」设置面板
        ├── SiteMirrorCard.vue               # 同步状态、页数、进度条与手动全量重建按钮
        ├── R2CacheSettingsSection.vue       # 静态缓存策略（Cache-Control）配置表单
        ├── MirrorSystemNotice.vue           # 右下角浮动缓存刷新提示卡片（root:overlay 插槽）
        └── use-mirror-sync.ts               # 状态轮询与重建提示响应式状态
```

### Worker 生命周期集成（`worker-hooks.ts`）

站点根部的 `worker-hooks.ts` 将 `r2-mirror` 的三个钩子直接接入 `@openrin/web-host`：

1. `onApiKernelInit: registerMirrorKernelService` — 向内核注册 `mirrorSync` 服务，供管理接口触发异步全量同步。
2. `onAfterApiMutation: handleMirrorAfterApiMutation` — 拦截所有成功的写操作 API，依据 `X-Rin-Cache-Scope` 响应头或路径分类器 `classifyMirrorMutation` 决定：
   - `scope === "none"`（如统计、媒体、令牌、通知、迁移以及不在全站白名单内的未知接口）：忽略。
   - `scope === "entry" | "comment" | "moments" | "friends"`（支持 `entry:1,2`、`comment:1,2` 多篇批量范围、历史 `type='page'` 条目 `/:slug` 增量同步以及 `/api/v1/admin/resources/{friends,moments}/*` 声明式资源路由）：携带 `X-D1-Bookmark`（保障 D1 Read Replication 一致性）发送 `mirror:sync` 队列消息做增量同步，绝不因编辑文章或历史页面触发全站重建。
   - `scope === "full"`（仅限显式全站级白名单路由：主题、站点设置含导航菜单、模块、导入、个人资料、演示回滚）：在 R2 写入 `_rin_mirror_dirty.json` 脏标记并在响应头附加 `X-Rin-Mirror-Rebuild-Required: 1`，由管理端右下角浮动卡片提示管理员一键全量重建，避免频繁改动设置引发重复全站渲染。
3. `onQueueBatch: handleMirrorQueueBatch` — 统一消费 `mirror:sync`、`mirror:render-batch`、`mirror:finalize`，并监听默认队列中的 `entries:compile-translation`（自动触发单篇增量同步）与 `media:rewrite-urls`（自动标记需全量重建）。

## 清单与能力声明

| 字段 | 值 |
| --- | --- |
| `manifestVersion` | `2` |
| `id` | `r2-mirror` |
| `kind` | `plugin` |
| `defaultEnabled` | `true` |
| `server` | `./src/server.ts` |
| `admin` | `./src/admin.ts` |
| `serverCapabilities.routes` | `["/v1/admin/mirror", "/v1/mirror"]` |
| `serverCapabilities.events` | `["admin:settings-sections"]` |

服务端依赖声明：`inject: { required: ["router"], optional: ["mirrorSync"] }`。

### 设置扩展（`admin:settings-sections`）

`src/server.ts` 注册了 `r2Cache` 设置区，持久化于 `site_settings` 键 `r2.cache`（`SETTING_KEYS.R2_CACHE_CONFIG`），控制写入 R2 的页面与静态资产缓存头；每次保存后会调用 `invalidateMetaSettingCaches` 刷新元缓存。

## HTTP API、Queue 与 R2 元数据契约

### 管理端 HTTP API

所有接口要求 `site:manage` 权限：

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/v1/admin/mirror/status` | 返回 `MirrorStatusDTO`：`bound`、`bindingName`、`initialized`、`pageCount`、`epoch`、`siteOrigin`、`job`（超过 120 秒未更新的 `running` 任务自动标记超时失败）、`needsRebuild`、`dirtyUpdatedAt`。 |
| `POST /api/v1/admin/mirror/sync` | 触发全量静态页面缓存重建。需已绑定 `SITE_BUCKET` 与 `TASK_QUEUE`；支持查询参数 `?background=1`，入队后返回 `202 Accepted` 及初始 `job`。 |
| `POST /api/v1/mirror/deploy-refresh` | 零密钥部署自动刷新接口（无需管理员会话）。校验请求头 `X-Rin-Deploy-Nonce` 与 R2 中 `_rin_mirror_deploy_nonce.json` 的有效期及常量时间匹配（`timingSafeEqual`），校验通过后立即删除一次性 Nonce 并通过 `TASK_QUEUE` 触发异步全量分片重建，返回 `202 { ok: true, queued: true }`（响应头带 `X-Rin-Cache-Scope: none` 与跳过 D1 书签）。 |

### 队列消息类型

| 任务 `type` | 作用 |
| --- | --- |
| `mirror:sync` | 同步入口消息；在同批次内自动按 `origin + scope + entryId` 去重合并，若包含 `full` 则折叠为一次全量计划。当待写路径数 `<= MIRROR_BATCH_SIZE` 时直接完成，否则拆分为分片任务。 |
| `mirror:render-batch` | 并行渲染分片 `paths` 至 R2 并写入独立分片回执（兼容历史 `offset` 串行载荷），全部完成后通过 R2 条件写原子锁触发一次 `mirror:finalize`。 |
| `mirror:finalize` | 汇总所有分片回执、原生批量删除失效旧 Key、写入新 `_rin_mirror_manifest.json`、清除脏标记、清理临时任务对象并执行 Cloudflare Zone Cache Purge。 |

### R2 对象键映射与元数据文件

- **路径映射（`mirror/paths.ts`）**：
  - `/` → `index.html`
  - `/post/hello` → `post/hello/index.html`
  - `/en/archive` → `en/archive/index.html`
  - 精确文件（`robots.txt`、`sitemap.xml`、`rss.xml`、`atom.xml`、`feed.json` 及各语言前缀版本）保持原路径作为 R2 Key。
- **元数据对象**：
  - `_rin_mirror_manifest.json`：当前静态缓存纪元（`epoch`）、全量 Key 集合与 `entryKeys` 索引。
  - `_rin_mirror_progress.json`：后台分片同步任务实时进度。
  - `_rin_mirror_dirty.json`：全局变更脏标记（仅在无更新的写入发生后才会在全量完成时清除）。
  - `_rin_mirror_assets_hash.json`：最近一次成功同步对应的客户端 `assets/` 与 `fonts/` SHA-256 指纹，用于部署时判断是否需要后台刷新已缓存 HTML。
  - `_rin_mirror_deploy_nonce.json`：部署自动刷新期间临时写入的一次性 32 字节十六进制 Nonce（5 分钟有效期，验证通过前即删除）。

### 管理端插槽与响应头协同

`src/admin.ts` 注册了以下扩展：
- `settings:sections`：`site-mirror`（`order: 5`）与 `r2-cache`（`order: 8`）。
- `root:overlay`：`mirror-notice`（`order: 20`），以固定右下角浮动卡片呈现（演示模式启用时自动上移避开右下角状态胶囊，登录与初始化页不渲染），当 `onApiResponse` 捕获到 `X-Rin-Mirror-Rebuild-Required: 1` 或触发 `admin:refresh-notices` 时显示重建提示。

## 数据库表与迁移

无独立数据库表或迁移。缓存配置复用 `site_settings`（`r2.cache`），静态页面清单与同步状态存储在绑定的 R2 存储桶中。

## 安装、配置与扩展

1. 在 `wrangler.jsonc` 绑定静态页面缓存 R2 存储桶（`SITE_BUCKET`）与 `TASK_QUEUE`，并建议配置 `SITE_ORIGIN`（如 `https://blog.example.com`）以支持队列内无请求上下文触发同步。
2. 如需同步后自动清除 Cloudflare CDN 边缘缓存，配置对应的 Zone Purge 凭证环境变量。
3. 自定义插件的写接口若希望精确控制静态缓存失效粒度，请使用 `@openrin/server/cache-scope` 提供的强类型辅助函数（避免手写裸响应头）：

```ts
import {
  cacheScopeMiddleware,
  resourceCacheScope,
  setCacheScope,
  skipD1Bookmark,
} from "@openrin/server/cache-scope";

// 整组路由跳过静态缓存同步（如内部状态更新或统计接口）
app.use("*", cacheScopeMiddleware("none"));

// 在具体处理器内设置单篇或多篇文章的增量同步范围
setCacheScope(c, resourceCacheScope("entry", entryId));
setCacheScope(c, resourceCacheScope("comment", entryIds));

// 延迟静态缓存处理（由调用方自行入队，对应 X-Rin-Cache-Defer-Sync）
setCacheScope(c, resourceCacheScope("entry", entryId), { deferStaticSync: true });

// 按需跳过 D1 只读副本会话书签传播
skipD1Bookmark(c);
```
