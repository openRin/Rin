# 评论系统

`comments` 为 Rin 文章与页面提供访客与登录用户嵌套讨论功能，支持 Cloudflare Turnstile 人机验证、可开关的先审后发机制、通知事件分发、按文章聚合的后台审核面板，以及静态 SSR 首屏直出 + 零 Vue 客户端交互岛（Island）。

## 架构概览

1. **静态直出 + 轻量 Island 渐进增强**：文章详情页在 SSR 阶段通过 `ssr.extendPageBatch("entry")` 与 `entry:after-content` 插槽直接将已审核评论树渲染为静态 HTML（`StaticComments` / `CommentThread`），读者仅在点击"发表评论"或"回复"时才由零框架 `Comments` Island 弹出表单对话框、按需检查登录态并加载 Turnstile 组件。
2. **反垃圾与前置拦截**：公开提交接口内置每分钟 20 次的限流（管理员跳过）、`comment:before-create` 熔断钩子（第三方反垃圾插件可同步拦截）以及通过 `requiresServices: ["turnstile"]` 自动接入的 Turnstile 校验。
3. **异步通知与统计联动**：新评论提交、后台回复与待审核评论通过后，通过 Queue 触发 `notifications:dispatch`——管理端通知（`comment.pending` / `comment.replied` / `comment.created`，管理员本人发评不触发）与读者直发邮件通知（`comment.replyNotice` / `comment.approvedNotice`，带幂等键与自回复/管理员去重），附带文章标题、父评论摘录、定位锚点 `#comment-<id>` 与四语言默认模板；并发射 `comment:after-create` 供 `analytics-insights` 记录评论时序趋势；同时向 `analytics:overview-batch` 贡献待审核评论数 `pendingComments`。

```text
plugins/comments/
├── rin.plugin.json
└── src/
    ├── server.ts                  # 服务端入口、通知事件注册、设置段与统计概览贡献
    ├── server/
    │   ├── routes-public.ts       # /v1/comments 公开拉取与提交（限流、Turnstile、钩子）
    │   ├── routes-admin.ts        # /v1/admin/comments 列表、按文章汇总、审核编辑与删除
    │   ├── routes-admin-create.ts # 后台批量操作 /batch 与导入创建接口
    │   ├── mappers.ts             # DTO 映射与 URL 协议清洗
    │   ├── comment-notifications.ts # 统一评论通知触发与去重分发模块
    │   ├── notification-events.ts # 5 个评论通知事件定义（含管理端与读者直发）
    │   ├── notification-reader-events.ts # 读者直发事件（replyNotice / approvedNotice）与四语言模板
    │   ├── settings.ts            # comments.config（requireApproval / notifyOnReply / notifyOnApproval）设置段
    │   └── mcp-tools.ts           # 5 个 MCP 评论管理工具
    ├── migrations.ts              # 0001_init_comments.sql
    ├── ssr.tsx                    # extendPageBatch("entry") 与 entry:after-content 插槽
    ├── ssr/
    │   ├── StaticComments.tsx     # 评论区容器与 Comments Island 挂载点
    │   └── CommentThread.tsx      # 递归嵌套评论树渲染
    ├── island.ts                  # Comments Island（事件委托、本地草稿、Turnstile、DOM 增量追加）
    ├── island/
    │   └── island-dom.ts          # 身份表单与评论节点 DOM 构建器
    ├── styles.less                # 评论列表、父卡片内嵌回复面板与回复按钮样式
    ├── admin.ts                   # /comments 路由、导航菜单与设置段注册
    └── admin/                     # CommentsPage、CommentItemCard、CommentEditDialog 等
```

## 清单与能力声明

| 清单字段 | 值 |
| :--- | :--- |
| `id` | `comments` |
| `defaultEnabled` / `locked` | `true` / `false` |
| `ownedTables` | `["comments"]` |
| 入口文件 | `server: ./src/server.ts`、`ssr: ./src/ssr.tsx`、`admin: ./src/admin.ts`、`styles: ./src/styles.less`、`migrations: ./src/migrations.ts` |
| `islands` | `{ "Comments": "./src/island.ts" }` |
| `serverCapabilities.routes` | `["/v1/comments", "/v1/admin/comments"]` |
| `serverCapabilities.publicReadRoutes` | `["/v1/comments"]` |
| `serverCapabilities.events` | `["analytics:overview-batch", "admin:settings-sections"]` |
| `serverCapabilities.services` | `["mcp", "notifier"]` |
| `serverCapabilities.requiresServices` | `["turnstile"]`（确保处理评论提交前按需激活 `turnstile` 插件） |
| 服务端 DI `inject` | 必需：`["router"]`；可选：`["notifier", "mcp", "turnstile"]` |
| SSR / Admin DI `inject` | `["ssr"]` / `["admin"]` |

**通知事件与配置**：
- **管理端通知事件（`audience: "admin"`）**：`comment.pending`（评论待审核）、`comment.created`（收到新留言）与 `comment.replied`（评论收到新回复），管理员本人发表或回复评论时不会向自己发送管理端提醒。
- **读者直发邮件事件（`audience: "recipient"`）**：`comment.replyNotice`（评论收到已通过回复时发给原评论者）与 `comment.approvedNotice`（待审核评论通过后发给评论者），自动复用已启用的邮件渠道直发至读者留下的邮箱，内置 `zh-CN` / `zh-TW` / `en` / `ja` 四语言模板、直达锚点 `#comment-<id>` 与幂等键去重（自动跳过自回复与已收到管理端通知的管理员）。
- **通知模板变量**：全部 5 个评论通知事件均提供 `avatarUrl` 变量（优先使用注册用户自定义头像，否则按评论设置的 Gravatar / 自定义 CDN 镜像地址生成，关闭 Gravatar 或无邮箱时为空字符串）。
- **配置段**：`id: "comments"`，对应存储键 `comments.config`（`{ requireApproval: boolean, notifyOnReply: boolean, notifyOnApproval: boolean }`，默认 `{ requireApproval: false, notifyOnReply: true, notifyOnApproval: true }`）。

| 场景 | 管理端通知 | 读者邮件提醒 |
| :--- | :--- | :--- |
| 管理员发表顶层评论 | 不触发 | 不触发 |
| 管理员回复访客（公开或后台接口） | 不触发 | 触发 `comment.replyNotice`（需开启 `notifyOnReply` 且原评论留有邮箱） |
| 访客发表顶层评论（免审） | 触发 `comment.created` | 不触发 |
| 访客回复其他访客（免审） | 触发 `comment.replied` | 触发 `comment.replyNotice`（自回复或回复管理员时不重复发信） |
| 访客提交待审核评论/回复 | 触发 `comment.pending` | 审核通过前不触发 |
| 管理员单个或批量通过待审核评论 | 不触发 | 触发 `comment.approvedNotice`（若开启 `notifyOnApproval`）；若为回复同时触发 `comment.replyNotice`（已通过评论二次编辑不重发） |

## HTTP API 与 MCP 工具

### HTTP API

| 方法 | 路径 | 权限 / 鉴权 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/comments?entryId=<id>` | 公开 | 获取指定公开可见文章下的已审核（`approved`）评论列表 |
| `POST` | `/api/v1/comments` | 公开 / 登录用户 | 提交评论或回复；限流 20 次/60s（管理员跳过）；执行 `comment:before-create`、Turnstile 校验、媒体引用同步与通知入队 |
| `GET` | `/api/v1/admin/comments/entries` | `comments:moderate` | 按文章聚合评论总数、待审/已审/已拒数量及最新评论时间 |
| `GET` | `/api/v1/admin/comments` | `comments:moderate` | 列出评论；支持 `status`、`entryId` 与分页（默认 20，最大 100；不分页时上限 200） |
| `POST` | `/api/v1/admin/comments` | `comments:moderate` | 管理员直接创建/导入评论（绕过 Turnstile，支持指定 `status` 与历史 `createdAt`） |
| `POST` | `/api/v1/admin/comments/batch` | `comments:moderate` | 批量执行 `approve`、`reject` 或 `delete`（删除时自动解除子回复 `parent_id` 并清理 `media_references`） |
| `PATCH` | `/api/v1/admin/comments/:id` | `comments:moderate` | 修改评论状态、正文、访客信息或创建时间；修改正文时重新同步媒体引用 |
| `DELETE` | `/api/v1/admin/comments/:id` | `comments:moderate` | 删除单条评论（先将子评论 `parent_id` 置空，并在存在媒体键时清理引用） |

### MCP 工具

| 工具名称 | 变更操作 | 所需权限 | 说明 |
| :--- | :---: | :--- | :--- |
| `list_comments` | 否 | `comments:moderate` | 按可选 `status`、`entryId` 分页列出评论 |
| `create_comment` | 是 | `comments:moderate` | 创建或迁移导入评论（支持 `parentId`、`status`、`createdAt`，绕过 Turnstile） |
| `update_comment` | 是 | `comments:moderate` | 按 ID 更新评论内容、状态、作者信息或时间戳 |
| `moderate_comment` | 是 | `comments:moderate` | 快捷将评论状态置为 `pending` / `approved` / `rejected` |
| `delete_comment` | 是 | `comments:moderate` | 按 ID 删除评论 |

## 数据库表与迁移

迁移文件：`src/migrations.ts`（`0001_init_comments.sql`）。在后台 Purge 清理该插件时，宿主自动删除 `comments` 表。

### `comments`

| 列名 | 类型与约束 | 说明 |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | 评论 ID |
| `entry_id` | `INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE` | 所属文章 ID |
| `user_id` | `INTEGER REFERENCES users(id) ON DELETE SET NULL` | 注册用户 ID（访客为 `NULL`） |
| `parent_id` | `INTEGER` | 回复的父评论 ID（顶层评论为 `NULL`） |
| `guest_name` / `guest_email` / `guest_website` | `TEXT DEFAULT '' NOT NULL` | 评论者昵称、邮箱与网站链接 |
| `content` | `TEXT NOT NULL` | 评论正文 |
| `status` | `TEXT DEFAULT 'approved' NOT NULL` | 审核状态：`pending`、`approved`、`rejected` |
| `created_at` / `updated_at` | `TEXT NOT NULL` | ISO-8601 UTC 时间戳 |

索引：`comments_entry_status_idx (entry_id, status, created_at)`、`comments_created_at_idx (created_at DESC)`。

## SSR 插槽、Island 与管理后台扩展

- **SSR 批次与插槽（`src/ssr.tsx`）**：
  - `ssr.extendPageBatch("entry", ...)`：利用 `subQuery` 与 `bindArgs` 在文章详情 D1 批次中同步查出 `status = 'approved'` 的评论并写入 `state.comments`。
  - `ssr.addSlot("entry:after-content", ...)`：在 `mode === "entry"` 时渲染 `StaticComments`，输出静态评论列表及 `Comments` Island 挂载标记。
- **客户端 Island（`Comments` → `src/island.ts`）**：
  - Props：`{ entryId: number, locale: SupportedLocale, turnstileSiteKey?: string }`。
  - 行为：全局事件委托 `[data-rin-new-comment]` 与 `[data-rin-comment-reply-id]`；按需向 `localStorage`（键 `rin-comment-draft-<entryId>`）保存草稿；打开弹窗时并发探测 `/api/v1/auth/me`（800ms 超时兜底）；若提交后直接为 `approved`，则通过 `appendCommentToThread` 即时插入 DOM 而无需整页刷新。
- **管理后台扩展（`src/admin.ts`）**：
  - 路由 `/comments`、菜单项 `comments`（`section: "content", order: 30`）。
  - 向 `settings:sections` 注册 `comments-settings`（`order: 30`，审核开关配置）。

## 扩展点与代码示例

| 事件名 | 调用模式 | Payload | 说明 |
| :--- | :--- | :--- | :--- |
| `comment:before-create` | `bail` | `{ entryId, content, guestName, guestEmail }` | 返回 `{ reject: true, reason: "..." }` 可直接以 HTTP 403 拒绝该条评论（用于反垃圾/敏感词过滤） |
| `comment:after-create` | `parallel` | `{ db, env, commentId, entryId, status, authorName, pagePath, ip, region }` | 评论入库后触发的异步副作用钩子（`analytics-insights` 监听此事件） |

### 示例：编写自定义反垃圾评论拦截插件

```ts
import "@openrin/blog-core/events";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";

const BLOCKED_KEYWORDS = ["free-casino", "buy-backlinks"];

export default defineServerPlugin({
  id: "comment-antispam",
  name: "Comment Anti-Spam",
  apply(ctx) {
    ctx.on("comment:before-create", ({ content, guestName }) => {
      const text = `${guestName} ${content}`.toLowerCase();
      if (BLOCKED_KEYWORDS.some((kw) => text.includes(kw))) {
        return { reject: true, reason: "Comment blocked by anti-spam filter" };
      }
      return undefined;
    });

    ctx.on("comment:after-create", async ({ commentId, entryId, status }) => {
      console.log(`New comment #${commentId} on entry #${entryId} (${status})`);
    });
  },
});
```
