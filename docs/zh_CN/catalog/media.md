# 媒体库与对象存储

`media` 是 Rin 的媒体资产与对象存储管理插件，支持 Cloudflare R2 自动探测与 S3 兼容对象存储，提供签名直传（Presign + Complete）、服务端/浏览器端多规格图片压缩变体、全站内容引用追踪、媒体域名批量重写以及桶内未索引（孤立）文件清理。

## 架构概览

1. **双存储与双通道上传**：自动通过 `resolveR2Bucket(env)` 探测 R2 绑定，并支持在后台配置 S3 兼容存储（`storage.s3`）。上传支持直接 `POST /upload`（`multipart/form-data` 或 JSON `sourceUrl`/`dataBase64`）以及两阶段签名上传（`POST /presign` → S3 直传或 Worker `PUT /signed-put/:token` → `POST /complete`），SVG 上传会自动通过 `sanitizeRenderedHtml` 清洗。
2. **多规格变体与 SSR 响应式注入**：绑定 Cloudflare Images 时通过 Queue 任务 `media-compress` 异步生成变体；未绑定时支持浏览器端压缩后经 `/:id/variants` 或 `/presign` 回传。SSR 端通过 `extendPageBatch` 和 `ssrMedia` 服务将 `variantsByUrl` 注入文章列表、文章详情、动态和友链页面。
3. **跨插件事件总线协作**：对外监听 `media:sync-references`、`media:store-image`、`media:extract-keys` 与 `media:start-url-rewrite`，使 `entries`、`comments`、`moments`、`friends` 等插件在零硬依赖的前提下完成图片保存与引用计数同步。

```text
plugins/media/
├── rin.plugin.json
└── src/
    ├── server.ts                  # 服务端入口、storage 设置段、Queue 任务与 media:* 事件监听
    ├── server/
    │   ├── routes.ts              # /v1/admin/media 路由聚合（含免登录 signed-put 与鉴权子路由）
    │   ├── routes-assets.ts       # 列表、单删、批量删与 cleanup-unused
    │   ├── routes-upload.ts       # /upload（multipart/JSON）与 /:id/variants
    │   ├── routes-signed.ts       # /presign 与 /complete
    │   ├── routes-signed-token.ts # HMAC-SHA256 签名工具与 PUT /signed-put/:token
    │   ├── routes-unexpected.ts   # /unexpected 扫描与 /unexpected/delete 清理
    │   ├── routes-compress.ts     # /compress-batch 与状态查询
    │   ├── routes-rewrite.ts      # /rewrite-urls 域名重写任务
    │   ├── fast-reader.ts         # media_variants 批量查询与 FastBatchContributor
    │   ├── storage-helpers.ts     # 大小校验、MIME 推断与活跃压缩任务锁
    │   └── mcp-tools.ts           # 5 个 MCP 工具定义
    ├── lib/                       # 上传存储、压缩任务、引用同步与回填、URL 重写核心逻辑
    ├── migrations.ts              # 0001_init_media.sql
    ├── ssr.tsx                    # 提供 ssrMedia 服务并扩展 entries / entry 批次
    ├── admin.ts                   # 提供 admin media 服务（ImagePickerDialog）、路由与设置段
    └── admin/                     # MediaPage、ArticleImagePickerDialog、StorageSettingsSection 等
```

## 清单与能力声明

| 清单字段 | 值 |
| :--- | :--- |
| `id` | `media` |
| `defaultEnabled` / `locked` | `true` / `false` |
| `ownedTables` | `["media_assets", "media_variants", "media_references"]` |
| 入口文件 | `server: ./src/server.ts`、`ssr: ./src/ssr.tsx`、`admin: ./src/admin.ts`、`migrations: ./src/migrations.ts` |
| `serverCapabilities.routes` | `["/v1/admin/media"]` |
| `serverCapabilities.events` | `["entry:after-batch", "public:entries-contributors", "public:entry-contributors", "admin:settings-sections", "media:sync-references", "media:store-image", "media:extract-keys", "media:start-url-rewrite"]` |
| `serverCapabilities.services` | `["queue", "mcp"]` |
| 服务端 DI `inject` | 必需：`["router"]`；可选：`["queue", "mcp", "db"]` |
| SSR DI | `inject: ["ssr"]`；对外提供 `ctx.provide("ssrMedia", { fetchVariants })` |
| Admin DI | `inject: ["admin"]`；对外提供 `ctx.provide("media", { ImagePickerDialog })` |

**Queue 任务与配置段**：
- **Queue 任务**：`media-compress`（通过 Cloudflare Images 绑定生成压缩变体）、`media:backfill-refs`（分阶段 `light`/`moments`/`comments`/`entries` 回填引用表）、`media:rewrite-urls`（批量重写数据库中的媒体访问域名）。
- **后台设置段**：注册 `id: "storage"`（存储键 `storage.s3`，`s3SecretAccessKey` 自动脱敏；当绑定静态页面加速存储桶时，校验 `s3AccessHost` 必须使用与静态页面站点不同的 Origin，并在写入后刷新元设置缓存）。
- **公开访问 URL 与浏览器直传 CORS**：
  - 配置独立媒体域名（`s3AccessHost`）后，媒体公开 URL 形如 `https://media.example.com/uploads/2026/12/<uuid>.webp`；未配置自定义媒体域名时，默认回退至 Worker 代理地址 `https://blog.example.com/blob/uploads/2026/12/<uuid>.webp`。
  - 使用 R2 / S3 签名直传（`s3-presigned`）时，需在存储桶 CORS 策略中放行后台站点来源：
    - `AllowedOrigin`：`https://blog.example.com`
    - `AllowedMethods`：`PUT`, `GET`, `HEAD`

## HTTP API 与 MCP 工具

### HTTP API

| 方法 | 路径 | 权限 / 鉴权 | 说明 |
| :--- | :--- | :--- | :--- |
| `PUT` | `/api/v1/admin/media/signed-put/:token` | 签名令牌（600s TTL） | 流式写入对象存储；若为 SVG 则先经 `sanitizeRenderedHtml` 清洗 |
| `GET` | `/api/v1/admin/media` | `media:upload` | 分页列出媒体资产、引用计数与变体（非管理员仅见本人上传） |
| `POST` | `/api/v1/admin/media/upload` | `media:upload` | 支持 `multipart/form-data`（可附带预生成变体）或 JSON（`sourceUrl` / `dataBase64`） |
| `POST` | `/api/v1/admin/media/:id/variants` | 上传者或管理员 | 为指定资产上传并入库浏览器端生成的压缩变体 |
| `POST` | `/api/v1/admin/media/presign` | `media:upload` | 申请原图及变体的上传凭证（S3 直传 `s3-presigned` 或 Worker 代理 `worker-signed`）与 `completeToken` |
| `POST` | `/api/v1/admin/media/complete` | `media:upload` | 通过 `HEAD` 校验已上传对象并落库，绑定 Images 且无预生成变体时自动入队 `media-compress` |
| `POST` | `/api/v1/admin/media/batch` | `media:upload` | 批量删除多个资产及其变体（活跃压缩任务期间拒绝删除） |
| `POST` | `/api/v1/admin/media/cleanup-unused` | `media:upload` | 一键清理当前可见范围内 `referenceCount === 0` 的未引用资产 |
| `DELETE` | `/api/v1/admin/media/:id` | 上传者或管理员 | 删除单个资产及其全部变体对象与记录 |
| `GET` | `/api/v1/admin/media/unexpected` | 管理员 | 扫描 R2/S3 中未出现在 `media_assets`/`media_variants` 的孤立对象（单次上限 1000） |
| `POST` | `/api/v1/admin/media/unexpected/delete` | 管理员 | 删除指定的未索引对象键（自动跳过已索引键以防误删） |
| `GET` | `/api/v1/admin/media/compress-batch/status` | `media:upload` | 查询批量压缩进度及 `imagesBound`、`queueBound` 状态 |
| `POST` | `/api/v1/admin/media/compress-batch` | `media:upload` | 启动批量压缩（有 Images 绑定时走 Queue，否则返回 `pendingAssetIds` 供浏览器端逐张处理） |
| `GET` | `/api/v1/admin/media/blurhash-missing` | `media:upload` | 分页查询缺少 `blurhash` 的存量位图资产与总数 |
| `POST` | `/api/v1/admin/media/blurhash-batch` | `media:upload` | 批量写入浏览器端生成的 BlurHash（单批最多 50 条） |
| `GET` | `/api/v1/admin/media/rewrite-urls` | `site:manage` | 查询媒体 URL 域名批量重写任务状态 |
| `POST` | `/api/v1/admin/media/rewrite-urls` | `site:manage` | 基于当前 `s3AccessHost` 入队全库媒体 URL 重写任务 |

### MCP 工具

| 工具名称 | 变更操作 | 所需权限 | 说明 |
| :--- | :---: | :--- | :--- |
| `list_media` | 否 | `media:upload` | 分页列出媒体资产与 `referenceCount`；可选 `includeReferences`、`includeVariants` |
| `upload_media` | 是 | `media:upload` | 通过 `sourceUrl` 或 `dataBase64` 上传图片并返回可嵌入文章的 `url` |
| `delete_media` | 是 | `media:upload` | 按单个 `id` 或数组 `ids` 批量删除媒体资产 |
| `list_unexpected_media` | 否 | `site:manage` | 按可选 `prefix` 扫描存储桶中未入库的孤立文件 |
| `delete_unexpected_media` | 是 | `site:manage` | 按 `keys` 数组删除未入库文件（已索引文件受保护） |

## 数据库表与迁移

迁移文件：`src/migrations.ts`（`0001_init_media.sql`、`0002_media_blurhash.sql`）。在后台 Purge 清理该插件时，宿主自动删除以下三张 `ownedTables`。

### `media_assets`

| 列名 | 类型与约束 | 说明 |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | 资产 ID |
| `key` | `TEXT NOT NULL`（唯一索引 `media_assets_key_unique`） | 对象存储键（如 `uploads/2026/12/<uuid>.webp`） |
| `url` | `TEXT NOT NULL`（索引 `media_assets_url_idx`） | 公网或 `/blob/` 访问地址 |
| `mime_type` / `size_bytes` | `TEXT NOT NULL` / `INTEGER NOT NULL` | MIME 类型与字节数 |
| `width` / `height` | `INTEGER` | 原图宽高（像素） |
| `blurhash` | `TEXT DEFAULT '' NOT NULL` | 图片 BlurHash 模糊占位字符串（受站点配置 `site.blurhash_enabled` 控制输出） |
| `storage_backend` | `TEXT NOT NULL` | 存储后端：`r2` 或 `s3` |
| `uploader_id` | `INTEGER REFERENCES users(id) ON DELETE SET NULL` | 上传用户 ID |
| `created_at` | `TEXT NOT NULL` | 创建时间 |

### `media_variants`

| 列名 | 类型与约束 | 说明 |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | 变体 ID |
| `asset_id` | `INTEGER NOT NULL REFERENCES media_assets(id) ON DELETE CASCADE` | 关联主资产 ID |
| `preset` | `TEXT NOT NULL`（与 `asset_id` 联合唯一） | 规格预设名（如缩略图/中图/大图） |
| `width` / `height` / `size_bytes` | `INTEGER NOT NULL` | 变体尺寸与字节数 |
| `key` / `url` / `mime_type` | `TEXT NOT NULL` | 变体存储键、访问 URL 与 MIME 类型 |

### `media_references`

| 列名 | 类型与约束 | 说明 |
| :--- | :--- | :--- |
| `media_key` | `TEXT NOT NULL` | 被引用的媒体键 |
| `ref_kind` | `TEXT NOT NULL` | 引用来源类型（如 `entry`、`moment`、`comment`、`friend`） |
| `ref_id` | `INTEGER NOT NULL DEFAULT 0` | 来源记录 ID（联合主键 `(media_key, ref_kind, ref_id)`） |
| `ref_label` | `TEXT NOT NULL DEFAULT ''` | 展示标签（如文章标题或 `#id`） |

索引：`media_references_ref_idx (ref_kind, ref_id)`。

## SSR 扩展与管理后台扩展

- **SSR 扩展（`src/ssr.tsx`）**：
  - 提供 DI 服务 `ssrMedia`：`{ fetchVariants(db, urls) }`，供 `tags`、`moments`、`friends` 等 SSR 插件按需加载响应式图片变体。
  - 通过 `ssr.extendPageBatch("entries", ...)` 与 `ssr.extendPageBatch("entry", ...)` 在文章列表/详情批次中填充 `state.variantsByUrl`。
- **管理后台扩展（`src/admin.ts`）**：
  - 注册页面路由 `/media` 与侧边栏菜单 `media`（`section: "content", order: 50`）。
  - 向 `settings:sections` 插槽注册 `media-storage`（`order: 10`，即 `StorageSettingsSection.vue`）。
  - 对外提供 Admin DI 服务 `media`：`{ ImagePickerDialog: ArticleImagePickerDialog }`，供其他后台插件复用图床选择器。

## 扩展点与代码示例

### 服务端跨插件事件

| 事件名 | 建议调用方式 | Payload | 返回值 / 作用 |
| :--- | :--- | :--- | :--- |
| `media:sync-references` | `emit.parallel` | `{ db, refKind, refId, refLabel, texts }` | 提取 `texts` 中的媒体键并同步 `media_references`（传空数组即可清空引用） |
| `media:store-image` | `emit.bail` | `{ context, file, uploaderId, options? }` | 校验并写入图片到对象存储，返回 `{ asset, insertStmt }` 或资产 DTO |
| `media:extract-keys` | `emit.bail` | `{ texts }` | 从文本集合提取引用的存储键数组 `string[]` |
| `media:start-url-rewrite` | `emit.bail` | `{ db, env, opts: { targetHost, oldHosts?, siteOrigin? } }` | 启动媒体访问域名批量重写任务 |

### 示例 1：在自定义内容插件保存/删除时同步媒体引用

```ts
await ctx.emit.parallel("media:sync-references" as never, {
  db: c.get("rawDb"),
  refKind: "portfolio",
  refId: project.id,
  refLabel: project.title,
  texts: [project.coverUrl, project.bodyMd],
} as never);
```

### 示例 2：在管理后台插件中可选复用 `media.ImagePickerDialog`

```ts
import { shallowRef } from "vue";
import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";

export const pickerComponent = shallowRef<unknown>(null);

export default defineAdminPlugin({
  id: "portfolio",
  inject: { required: ["admin"], optional: ["media"] },
  apply(ctx) {
    ctx.inject(["media"], (mediaCtx) => {
      pickerComponent.value = mediaCtx.require("media").ImagePickerDialog;
      mediaCtx.onDispose(() => {
        pickerComponent.value = null;
      });
    });
  },
});
```

### 示例 3：在 SSR 插件中通过 `ssrMedia` 获取响应式变体

```ts
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";

export default defineSsrPlugin({
  id: "gallery",
  inject: { required: ["ssr"], optional: ["ssrMedia"] },
  apply(ctx) {
    const ssrMedia = ctx.service("ssrMedia");
    // 在页面 load() 中调用：
    // const variants = ssrMedia ? await ssrMedia.fetchVariants(db, imageUrls) : new Map();
  },
});
```
