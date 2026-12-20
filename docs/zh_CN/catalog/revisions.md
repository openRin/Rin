# 历史版本

`revisions` 在每次保存文章时自动记录历史快照，支持在编辑器内按行对比差异并一键无损回滚。

**插件 ID**：`revisions` · **默认启用**：否（按需启用） · **后台入口**：文章编辑器顶栏「历史版本」按钮 · **可选绑定**：`TASK_QUEUE`（回滚后触发重新编译）

- **自动快照**：监听文章保存，当标题、摘要或正文发生变化时自动留存修改前内容（每个语言默认保留最近 **20** 个版本）。
- **行级差异对比**：内置轻量 LCS 行级 Diff 视图（`diff-lines.ts`），清晰高亮新增、删除与未变更行。
- **无损回滚**：恢复任意历史版本前，系统会先把**当前版本**另存为一条 `before-restore` 快照，随时可以反悔。
- **零侵入设计**：未启用时不建表、不在编辑器顶栏显示多余按钮；启用后自动执行独立迁移。


## 界面预览

![启用历史版本插件后，在文章编辑器顶栏提供修订历史入口](/screenshots/admin-editor.webp)

## 启用与使用

1. 前往 **管理后台 → 功能模块**，启用 **历史版本（`revisions`）**。
2. 打开任意已有文章的编辑页，点击顶部操作栏（`editor:header-actions`）中的 **历史版本** 按钮。
3. 在弹窗左侧选择需要查看的历史快照，右侧会立即展示该快照与**当前编辑器正文**的逐行差异。
4. 点击 **恢复此版本** 并确认：
   - 当前数据库中的内容会先被备份为 `before-restore`（界面标记为恢复前备份）。
   - 所选快照写回 `entry_translations` 并入队 `entries:compile-translation` 重新编译 HTML 与更新缓存纪元。
5. 不再需要的旧快照可以直接在弹窗中单独删除。

> 超长文章提示：当对比文本合计超过 `4000` 行或动态规划矩阵超过 `500,000` 格时，差异视图会优雅降级为整块增删展示（标记 `truncated: true`），避免浏览器卡顿。

<details>
<summary>开发者参考（API、事件钩子与数据库表）</summary>

### 能力与入口

- 入口：`server: ./src/server.ts`、`admin: ./src/admin.ts`、`migrations: ./src/migrations/index.ts`
- `ownedTables`：`["entry_revisions"]`
- 监听事件：`entry:before-update`（在 `entries` 更新 `db.batch()` 提交前追加快照写入与修剪语句）
- 后台插槽：`editor:header-actions`（`id: "revisions:trigger"`, `order: 30`）
- 数据保留策略：`MAX_REVISIONS_PER_LOCALE = 20`

### HTTP API

所有端点挂载于 `/api/v1/admin/entries`，均需登录且具备目标文章的管理权限（`canManageEntry`），响应设置 `setCacheScope(c, "none")`（回滚已发布文章除外）：

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/v1/admin/entries/:id/revisions` | 列出指定文章的修订快照摘要；支持可选 `?locale=` 过滤 |
| `GET` | `/api/v1/admin/entries/:id/revisions/:revId` | 获取单条快照的完整 `title`、`summary`、`contentMd` 与元数据 |
| `POST` | `/api/v1/admin/entries/:id/revisions/:revId/restore` | 先备份 `before-restore`，再回滚目标语言译文、推进缓存纪元并入队 `entries:compile-translation` 与触发 `entry:after-update` |
| `DELETE` | `/api/v1/admin/entries/:id/revisions/:revId` | 删除单条历史快照 |

### 数据库迁移（`src/migrations/index.ts`）

- `0001_init_revisions.sql`：创建 `entry_revisions` 表与索引 `idx_entry_revisions_entry_locale_created (entry_id, locale, created_at DESC, id DESC)`。
- `0002_revisions_entry_created_idx.sql`：新增索引 `idx_entry_revisions_entry_created (entry_id, created_at DESC, id DESC)`，加速跨语言列表查询。

| 列名 | 类型与约束 | 说明 |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | 快照 ID |
| `entry_id` | `INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE` | 所属文章 ID |
| `locale` | `TEXT NOT NULL` | 语言标签 |
| `title` / `summary` / `content_md` | `TEXT` | 标题、摘要与 Markdown 原文 |
| `author_id` | `INTEGER` | 触发修改或恢复的操作者用户 ID |
| `reason` | `TEXT NOT NULL DEFAULT 'save'` | 来源：`save` 或 `before-restore` |
| `created_at` | `TEXT NOT NULL` | ISO-8601 UTC 时间戳 |

</details>
