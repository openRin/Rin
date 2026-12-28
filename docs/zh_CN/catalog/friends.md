# 友情链接

`friends` 提供友链展示、公开自助申请（含浏览器端头像裁剪）、拖拽排序、头像本地化与批量重压缩，以及定时可达性健康检查。

**插件 ID**：`friends` · **默认启用**：是 · **后台入口**：友链 · **可选绑定**：`turnstile`、`rateLimiter`、`TASK_QUEUE`

- **自助申请与头像裁剪**：前台 `/friends` 内置延迟激活（`idle`）的申请弹窗，支持粘贴头像 URL 或直接裁剪上传（≤ 2MB），自动接入 Turnstile 防护。
- **拖拽自由排序**：后台支持跨页拖拽重排，底层使用 Fractional Index（`rank_key`）算法实现 $O(1)$ 单行更新。
- **头像本地化与批量重压缩**：一键将外链头像抓取转存至本站对象存储（含 SSRF 防护），并支持批量压缩已有头像节省带宽。
- **定时健康检查**：内置 Cron 任务（`friends:health`）定期巡检友链可达性，标记 `healthy` / `unreachable`。


## 界面预览

![前台 /friends 友情链接页面与申请入口](/screenshots/plugin-friends-public.webp)

![后台友链管理卡片、状态徽章与连通性检测](/screenshots/plugin-friends-admin.webp)

## 后台使用与设置

1. **配置申请规则与公告**：前往 **管理后台 → 设置 → 友链设置**，可切换 **自动通过申请（`autoAccept`）**，并编辑公开显示在申请区上方的 Markdown 申请须知（`friends.notice`，最长 10,000 字）。
2. **审核与批量操作**：在 **管理后台 → 友链** 支持按状态筛选、单个/批量通过、拒绝与删除。
3. **拖拽排序**：直接拖动友链行即可调整前台展示顺序（调用 `POST /api/v1/admin/friends/reorder`）。
4. **头像维护**：
   - **本地化外链头像**：并发抓取外链头像（自动跳过本站 URL）并写入媒体库，同时纳入实时引用保护。
   - **批量重压缩头像**：选中友链一键触发压缩（有 Queue 绑定时返回 `202` 异步执行，否则支持浏览器端处理）。
5. **通知提醒**：访客提交新申请时自动触发 `friend.applied` 管理端通知（内置四语言模板）。

<details>
<summary>开发者参考（API、MCP、Cron、迁移与声明式资源）</summary>

### 能力与入口

- 入口：`server`、`ssr`、`admin`、`migrations`、`islands: { FriendApply: ./src/island.ts }`
- `ownedTables`：`["friends"]`
- 定时与队列：Cron `friends:health`（6 并发探测最多 20 条）；Queue `friends:recompress-avatars`
- 协作：`requiresServices: ["turnstile"]`；贡献 `sitemap:urls` 与 `analytics:overview-batch`（`pendingFriends`）；注册声明式资源 `friends/links`（`@openrin/edge-core/resources`）

### HTTP API

| 方法 | 路径 | 权限 / 限流 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/friends` | 公开 | 获取已审核通过的友链列表 |
| `POST` | `/api/v1/friends/apply` | 公开（15 次/60s） | 提交申请（JSON 或 `multipart/form-data`，`avatarFile` ≤ 2MB，校验 Turnstile） |
| `GET` / `POST` | `/api/v1/admin/friends` | `friends:manage` | 分页查询（支持 `status`）与直接新增 |
| `POST` | `/api/v1/admin/friends/reorder` | `friends:manage` | Fractional Index 拖拽排序（无 `rank_key` 时回退 `sort_order`） |
| `POST` | `/api/v1/admin/friends/check-health` | `friends:manage` | 手动触发连通性检查（支持 `afterId` / `limit` 游标分批检测全部已通过友链） |
| `POST` | `/api/v1/admin/friends/batch` | `friends:manage` | 批量 `approve` / `reject` / `delete` |
| `POST` | `/api/v1/admin/friends/localize-avatars` | `friends:manage` | 4 并发 SSRF 防护抓取并转存外链头像 |
| `POST` | `/api/v1/admin/friends/recompress-avatars` | `friends:manage` | 批量重压缩头像（支持 `force`；Queue 模式返回 `202`） |
| `PATCH` / `DELETE` | `/api/v1/admin/friends/:id` | `friends:manage` | 更新或删除友链（同步媒体引用） |

### MCP 工具

| 工具名称 | 变更操作 | 所需权限 | 说明 |
| :--- | :---: | :--- | :--- |
| `list_friends` | 否 | `friends:manage` | 按 `status` 分页列出友链 |
| `create_friend` | 是 | `friends:manage` | 新增友链（必填 `name`、`siteUrl`、`avatarUrl`） |
| `update_friend` | 是 | `friends:manage` | 更新友链信息或状态 |
| `delete_friend` | 是 | `friends:manage` | 删除友链 |

### 数据库迁移（`src/migrations.ts`）

- `0001_init_friends.sql`：创建 `friends` 表（`name`、`description`、`avatar_url`、`site_url`、`rss_url`、`user_id`、`status`、`health_status`、`last_checked_at`、`sort_order`、时间戳）。
- `0002_friends_rank_key.sql`：新增 `rank_key TEXT NOT NULL DEFAULT ''` 列支持 Fractional Index 排序。
- `0003_friends_perf_indexes.sql`：重建 5 个高性能索引：`friends_status_display_order_idx`、`friends_rank_key_nonempty_idx`、`friends_status_health_idx`、`friends_avatar_url_idx`、`friends_user_id_idx`。

### SSR 与主题契约

- 前台导航：`/friends`（`order: 30`）；`FriendApply` Island 以 `hydrate: "idle"` 挂载并通过 `slots.friendApply` 传入 `theme.pages.Friends`。详见 [主题开发指南](../plugins/theme-development.md)。

</details>
