# 媒体库与对象存储

`media` 统一管理站点的图片与文件上传、对象存储配置、多规格压缩、BlurHash 模糊占位与全站引用保护。

**插件 ID**：`media` · **默认启用**：是 · **后台入口**：媒体库 · **可选绑定**：`r2`、`images`、`TASK_QUEUE`

- **R2 自动探测 + S3 兼容**：开箱自动识别 R2 绑定，也可在后台接入任意 S3 兼容对象存储。
- **签名直传与安全清洗**：支持两阶段 Presign 直传（大文件不经 Worker 内存），SVG 上传自动经 `sanitizeSvg`（`@openrin/markdown/edge`）清洗。
- **多规格压缩与 BlurHash 占位**：绑定 Cloudflare Images 时走 Queue 异步生成响应式变体；未绑定时支持浏览器端压缩与批量补全 BlurHash。
- **全站实时引用保护**：自动追踪文章、动态、评论以及站点头像/图标、页脚、友链公告/头像的实时引用（`media-live-refs.ts`），防止误删在用资源。
- **域名批量重写与孤立文件清理**：更换媒体域名后可一键入队全库重写，并扫描清理存储桶内未入库的孤立对象。

![管理后台媒体库](/screenshots/admin-media.webp)

## 存储配置、直传 CORS 与日常维护

1. **配置公开访问域名（推荐）**：前往 **管理后台 → 设置 → 对象存储**。
   - 配置 `s3AccessHost` 后，图片 URL 形如 `https://media.example.com/uploads/2026/12/<uuid>.webp`。
   - 未配置时默认通过 Worker 代理地址 `https://blog.example.com/blob/...` 访问。
   - 若同时启用了静态页面加速（`SITE_BUCKET`），`s3AccessHost` 必须使用与站点主域名不同的 Origin。
2. **配置浏览器直传 CORS**：使用 R2/S3 签名直传（`s3-presigned`）时，请在存储桶 CORS 策略中放行后台站点来源：
   - `AllowedOrigin`：`https://blog.example.com`
   - `AllowedMethods`：`PUT`、`GET`、`HEAD`
3. **压缩与 BlurHash 回填**：在 **媒体库** 工具栏可一键启动存量图片批量压缩与缺失 BlurHash 补全（有 `images` + `TASK_QUEUE` 绑定时走服务端队列，否则由浏览器端逐张安全处理）。
4. **安全清理**：点击 **清理未引用** 只会移除引用计数为 0 的资源；站点头像、站点图标、页脚 HTML、友链公告与友链头像均受实时引用扫描（`media-live-refs.ts`）保护，不会被误删。

<details>
<summary>开发者参考（API、MCP、服务契约与数据库迁移）</summary>

### 能力、Queue 与对外服务

- `ownedTables`：`["media_assets", "media_variants", "media_references"]`
- Queue 任务：`media-compress`（Images 变体生成）、`media:backfill-refs`（分阶段回填引用表）、`media:rewrite-urls`（批量重写域名）
- SSR DI 服务 `ssrMedia`：`fetchVariants(db, urls)`、`fetchBlurHashes(db, urls)`、`fetchMediaMetadata(db, urls)`；并在 `entries`/`entry` 页面批次中自动注入 `variantsByUrl` 与 `blurhashByUrl`
- Admin DI 服务 `media`：`{ ImagePickerDialog }`，供其他后台插件复用图床选择器
- 设置段：`id: "storage"`（`storage.s3`，`s3SecretAccessKey` 自动脱敏）

### HTTP API

| 方法 | 路径 | 权限 / 鉴权 | 说明 |
| :--- | :--- | :--- | :--- |
| `PUT` | `/api/v1/admin/media/signed-put/:token` | 签名令牌（600s TTL） | 流式写入对象存储（SVG 自动清洗） |
| `GET` | `/api/v1/admin/media` | `media:upload` | 分页列出资产、引用计数与变体 |
| `POST` | `/api/v1/admin/media/upload` | `media:upload` | `multipart/form-data` 或 JSON（`sourceUrl` / `dataBase64`）上传 |
| `POST` | `/api/v1/admin/media/:id/variants` | 上传者或管理员 | 上传浏览器端生成的压缩变体 |
| `POST` | `/api/v1/admin/media/presign` / `/complete` | `media:upload` | 两阶段签名直传凭证与 `HEAD` 校验落库 |
| `POST` | `/api/v1/admin/media/batch` | `media:upload` | 批量删除（活跃压缩任务期间拒绝） |
| `POST` | `/api/v1/admin/media/cleanup-unused` | `media:upload` | 清理可见范围内 `referenceCount === 0` 且无实时引用的资产 |
| `DELETE` | `/api/v1/admin/media/:id` | 上传者或管理员 | 删除单个资产及全部变体 |
| `GET` / `POST` | `/api/v1/admin/media/unexpected`、`/delete` | 管理员 | 扫描并清理存储桶中未入库的孤立对象（单次上限 1000） |
| `GET` / `POST` | `/api/v1/admin/media/compress-batch*` | `media:upload` | 批量压缩启动与进度查询 |
| `GET` / `POST` | `/api/v1/admin/media/blurhash-missing`、`/blurhash-batch` | `media:upload` | 分页查询缺失 BlurHash 的位图并批量回写（单批最多 50 条） |
| `GET` / `POST` | `/api/v1/admin/media/rewrite-urls` | `site:manage` | 查询或启动全库媒体域名重写任务 |

### MCP 工具

| 工具名称 | 变更操作 | 所需权限 | 说明 |
| :--- | :---: | :--- | :--- |
| `list_media` | 否 | `media:upload` | 分页列出资产与 `referenceCount` |
| `upload_media` | 是 | `media:upload` | 通过 `sourceUrl` 或 `dataBase64` 上传并返回 `url` |
| `delete_media` | 是 | `media:upload` | 按 `id` 或 `ids` 批量删除 |
| `list_unexpected_media` | 否 | `site:manage` | 扫描桶内未入库孤立对象 |
| `delete_unexpected_media` | 是 | `site:manage` | 按 `keys` 删除孤立对象（已索引键受保护） |

### 跨插件事件契约

| 事件名 | 调用模式 | Payload | 作用 |
| :--- | :--- | :--- | :--- |
| `media:sync-references` | `parallel` | `{ db, refKind, refId, refLabel, texts }` | 提取文本中的媒体键并同步 `media_references` |
| `media:store-image` | `bail` | `{ context, file, uploaderId, options? }` | 校验并保存图片，返回资产 DTO 或 `{ asset, insertStmt }` |
| `media:extract-keys` | `bail` | `{ texts }` | 提取存储键数组 `string[]` |
| `media:start-url-rewrite` | `bail` | `{ db, env, opts }` | 启动媒体 URL 批量重写任务 |

### 数据库迁移（`src/migrations.ts`）

- `0001_init_media.sql`：创建 `media_assets`、`media_variants`、`media_references`。
- `0002_media_blurhash.sql`：为 `media_assets` 增加 `blurhash` 列。
- `0003_media_perf_indexes.sql`：替换旧索引为 `media_assets_url_meta_idx`、`media_variants_key_idx`、`media_assets_missing_blurhash_idx`（部分索引），并创建联合视图 `v_media_url_metadata` 以单次查询返回资产尺寸、BlurHash 与全部变体。

</details>
