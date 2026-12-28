# 评论系统

`comments` 为文章提供访客与登录用户嵌套讨论、后台按文章审核、邮件提醒与零框架交互岛。

**插件 ID**：`comments` · **默认启用**：是 · **后台入口**：评论 · **可选绑定**：`turnstile`、`rateLimiter`

- **静态直出 + 轻量交互岛**：SSR 首屏直接输出已审核评论树；点击回复/评论时才弹出桌面端 **Popover** 或移动端 **Drawer**。
- **贴心阅读交互**：默认**最新倒序**并支持正/倒序切换（记住偏好）、锚点 `#comment-<id>` 平滑定位高亮、访客昵称/邮箱本地记忆、草稿自动保存以及待审核评论本地预览。
- **反垃圾与审核**：内置先审后发开关、发言冷却时间、20 次/60 秒限流与 Turnstile 人机验证。
- **可选图片附件（默认关闭）**：开启后支持粘贴、拖拽或选择图片，浏览器本地压缩后以 Base64 独立存入 D1 `comment_images` 表（与 R2 媒体库隔离，静态缓存 HTML 不内联图片 Base64），内置含图必审、Cloudflare `RATE_LIMITER` 边缘限流（未绑定时后台会提示 `wrangler.jsonc` 配置片段）、Magic Byte 校验与 50 MB 总容量上限。
- **完整通知矩阵**：自动区分管理端通知与读者直发邮件，支持 Gravatar 与自定义 CDN 镜像地址。


## 界面预览

![前台文章评论区，支持嵌套回复与作者标识](/screenshots/plugin-comments-public.webp)

![后台评论管理列表与状态筛选](/screenshots/plugin-comments-admin.webp)

## 配置与通知规则

前往 **管理后台 → 设置 → 评论设置**（存储键 `comments.config`）可配置全部 10 项参数：

| 设置项 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `requireApproval` | `false` | 开启后访客新评论进入 `pending` 待审队列 |
| `notifyOnReply` | `true` | 评论收到已通过回复时邮件通知原评论者（需原评论留有邮箱） |
| `notifyOnApproval` | `true` | 待审核评论通过后邮件通知评论者 |
| `cooldownSeconds` | `20` | 访客连续评论冷却秒数（`0`–`3600`，管理员不受限） |
| `gravatarEnabled` | `true` | 是否为访客评论与通知生成 Gravatar 头像 |
| `gravatarBaseUrl` | 默认 Gravatar | 自定义头像镜像地址（可替换为国内可用镜像） |
| `imagesEnabled` | `false` | 是否允许访客在评论中附加图片（默认关闭） |
| `imagesRequireApproval` | `true` | 含图片的非管理员评论强制进入待审队列（未通过前公开图片接口返回 404） |
| `imageMaxCount` | `2` | 单条评论允许附加的最大图片数量（`1`–`4`） |
| `imageMaxSizeKb` | `200` | 单张压缩后图片最大字节数（`32`–`512` KB，服务端解码后二次校验） |

### 通知触发矩阵

全部 5 个事件均包含四语言默认模板、`#comment-<id>` 直达锚点与 `avatarUrl` 变量：

| 场景 | 管理端通知 | 读者邮件提醒 |
| :--- | :--- | :--- |
| 管理员发表顶层评论 | 不触发 | 不触发 |
| 管理员回复访客（公开或后台接口） | 不触发 | 触发 `comment.replyNotice`（需开启 `notifyOnReply` 且原评论留有邮箱） |
| 访客发表顶层评论（免审） | 触发 `comment.created` | 不触发 |
| 访客回复其他访客（免审） | 触发 `comment.replied` | 触发 `comment.replyNotice`（自回复或回复管理员时不重复发信） |
| 访客提交待审核评论/回复 | 触发 `comment.pending` | 审核通过前不触发 |
| 管理员单个或批量通过待审核评论 | 不触发 | 触发 `comment.approvedNotice`（若开启 `notifyOnApproval`）；若为回复同时触发 `comment.replyNotice`（二次编辑不重发） |

<details>
<summary>开发者参考（API、MCP、Island 与扩展钩子）</summary>

### 能力与入口

- 入口：`server`、`ssr`、`admin`、`styles`、`migrations`、`islands: { Comments: ./src/island.ts }`
- `ownedTables`：`["comments", "comment_images"]`
- 依赖与协作：`requiresServices: ["turnstile"]`；贡献 `analytics:overview-batch`（`pendingComments`）；发射 `comment:after-create` 供 `analytics-insights` 采集趋势。

### HTTP API

| 方法 | 路径 | 权限 / 鉴权 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/comments?entryId=<id>` | 公开 | 获取已审核（`approved`）评论列表（含轻量图片元数据，不含 Base64） |
| `GET` | `/api/v1/comments/images/:id` | 公开 | 懒加载已审核评论的公开图片（返回 `max-age=300, s-maxage=3600` 缓存及 `nosniff` / `sandbox` 安全头；未审核返回 404） |
| `POST` | `/api/v1/comments` | 公开 / 登录（Cloudflare `RATE_LIMITER`） | 提交评论/回复（支持原子附加 `images`，触发 `comment:before-create`、Turnstile、冷却、Magic Byte 校验与 50 MB 容量检查） |
| `GET` | `/api/v1/admin/comments/images/:id` | `comments:moderate` | 后台预览任意状态评论的图片（`private, no-store`） |
| `GET` | `/api/v1/admin/comments/entries` | `comments:moderate` | 按文章聚合评论与待审数量 |
| `GET` | `/api/v1/admin/comments` | `comments:moderate` | 列出评论（支持 `status`、`entryId` 与分页，默认 20 / 最大 100） |
| `POST` | `/api/v1/admin/comments` | `comments:moderate` | 管理员直接创建/导入评论（跳过 Turnstile） |
| `POST` | `/api/v1/admin/comments/batch` | `comments:moderate` | 批量 `approve` / `reject` / `delete` |
| `PATCH` | `/api/v1/admin/comments/:id` | `comments:moderate` | 修改状态、正文、访客信息或时间 |
| `DELETE` | `/api/v1/admin/comments/:id` | `comments:moderate` | 删除单条评论（子评论 `parent_id` 置空并清理媒体引用） |

### MCP 工具

| 工具名称 | 变更操作 | 所需权限 | 说明 |
| :--- | :---: | :--- | :--- |
| `list_comments` | 否 | `comments:moderate` | 分页列出评论 |
| `create_comment` | 是 | `comments:moderate` | 创建或导入评论（绕过 Turnstile） |
| `update_comment` | 是 | `comments:moderate` | 更新内容、状态或元数据 |
| `moderate_comment` | 是 | `comments:moderate` | 快捷置为 `pending` / `approved` / `rejected` |
| `delete_comment` | 是 | `comments:moderate` | 按 ID 删除评论 |

### 数据库表（`0001_init_comments.sql` / `0003_comment_images.sql` / `0019_comment_images.sql`）

- `comments`：`id`、`entry_id`（级联删除）、`user_id`（可空）、`parent_id`、`guest_name`、`guest_email`、`guest_website`、`content`、`status`（`pending`/`approved`/`rejected`）、`created_at`、`updated_at`。
- `comment_images`：`id`（UUID）、`comment_id`（级联删除）、`entry_id`（级联删除）、`sort_order`、`mime_type`（仅 `webp`/`jpeg`/`png`/`gif`）、`size_bytes`、`width`、`height`、`data_base64`、`created_at`。
- 索引：`comments_entry_status_idx (entry_id, status, created_at)`、`comments_created_at_idx (created_at DESC)`、`comment_images_comment_order_idx (comment_id, sort_order, id)`、`comment_images_entry_id_idx (entry_id)`、`comment_images_size_bytes_idx (size_bytes)`。

### SSR、Island 与自定义事件

- SSR：`extendPageBatch("entry")` 同步查询已审核评论；`entry:after-content` 插槽渲染 `StaticComments`（自动合并 `comment.meta` 与 `extras.commentMetaById`，通过 `appendCommentMetaExtras` 写入，仅以纯文本渲染最多 8 项元信息）并挂载 `Comments` Island。
- Island（`{ entryId, locale, turnstileSiteKey? }`）：支持桌面端 Popover（`comment-popover.ts`）/ 移动端 Drawer（`comment-drawer.ts`）、正/倒序切换（`comment-sort.ts`，默认 `newest`）、锚点高亮滚动（`comment-highlight.ts`）、草稿/访客资料/待审核本地预览存储（`pending-storage.ts`、`guest-profile-storage.ts`）；动态追加评论后在根节点派发 `rin:comment-appended` 自定义事件。
- Admin 插槽：后台评论卡片底部提供 `comments:item-meta` 插槽（传入 `{ comment }`）并自动渲染纯文本 `comment.meta`。
- 事件钩子（`@openrin/blog-core/events`）：
  - `comment:before-create`（`bail`，返回 HTTP 403）与 `comment:after-create`（`parallel`，`POST /v1/comments` 与 `POST /v1/admin/comments` 均触发；后台创建不传 `pagePath` 避免污染统计）均透传脱敏后的只读 `request: EventRequestContext`（剥离 `cookie`/`authorization`/`cf-access-*`/`x-api-key`/`x-rin-deploy-*`/`x-rin-internal-*`/`x-rin-auth-*`/`x-rin-secret-*` 等敏感头，优先保留 `user-agent`、`sec-ch-ua*`、`accept-language`、`referer`、`origin` 等常规头、归一化 `ip` 与白名单 `cf` 字段）；`comment:after-create` 若向 `comment.meta` 写入元信息，将在 `201` 响应前自动清洗返回（公开响应自动剥离 `pluginMeta`）。
  - `comments:hydrate-batch-plan`（`serial`）：在 `GET /v1/comments` 与 `GET /v1/admin/comments` 中批量回填 `meta` / `pluginMeta`（构造 `IN (...)` 查询时请按 `<= 80` 分片以遵守 D1 绑定参数上限）。
  - `comment:after-moderate`、`comment:after-delete`、`comment:after-batch`（`parallel`）：审核、删除与批量操作后的异步副作用钩子。

</details>
