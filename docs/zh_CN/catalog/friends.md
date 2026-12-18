# 友情链接

`friends` 为 Rin 提供完整的友情链接（Blogroll）展示、公开自助申请、头像裁剪上传与外链头像本地化、Cloudflare Cron 定时可达性健康检查，以及基于 `@openrin/edge-core/resources` 的声明式资源注册能力。

## 架构概览

1. **公开自助申请与原子入库**：前台 `/friends` 页面通过 `hydrate: "idle"` 延迟激活零 Vue 的 `FriendApply` Island，支持访客填写站点信息并直接粘贴头像 URL 或在浏览器端裁剪上传头像（`multipart/form-data`，上限 2MB）。服务端通过 `media:store-image`（`deferDbInsert: true`、`verifyMagicBytes: true`）校验并上传头像，将媒体记录与友链记录合并进同一次 D1 `db.batch()` 写入，并触发 `friend.applied` 通知事件。
2. **外链头像本地化与定时健康检查**：
   - `POST /api/v1/admin/friends/localize-avatars` 以 4 并发安全抓取外链头像（SSRF 主机黑名单防护、8 秒超时、魔数与 SVG 嗅探），经 `media` 插件转存到本地 R2/S3 并更新 `avatar_url`。
   - 注册 `friends:health` Cron 任务与手动触发接口，按 `last_checked_at ASC` 每次以 6 并发探测最多 20 个已通过友链（优先 `HEAD` 4 秒超时，遇 405/403/400/501 回退 `GET`），更新 `health_status`（`healthy` / `unreachable`）。
3. **声明式资源与跨插件协作**：通过 `ctx.inject(["resources"])` 注册声明式资源 `friends/links`；同时接入 `turnstile`（`requiresServices`）、`ssrMedia`、`sitemap:urls` 与 `analytics:overview-batch`（贡献 `pendingFriends`）。

```text
plugins/friends/
├── rin.plugin.json
└── src/
    ├── server.ts                  # 服务端入口、Cron、通知事件、设置段、声明式资源注册
    ├── server/
    │   ├── routes.ts              # 路由导出聚合
    │   ├── routes-public.ts       # /v1/friends 列表与 /apply（JSON / multipart、限流、Turnstile）
    │   ├── routes-admin.ts        # /v1/admin/friends CRUD、/batch、/check-health、/localize-avatars
    │   ├── friends-avatars.ts     # 外链头像 SSRF 防护抓取与本地化转存
    │   ├── friends-health.ts      # 并发友链可达性探针
    │   ├── fast-reader.ts         # fetchFriendsPageFast（含友链公告 HTML 与媒体变体）
    │   ├── notification-events.ts # friend.applied 四语言通知事件与默认模板
    │   ├── settings.ts            # friends.config（autoAccept）与 friends.notice（Markdown 公告）
    │   └── mcp-tools.ts           # 4 个 MCP 友链管理工具
    ├── migrations.ts              # 0001_init_friends.sql
    ├── ssr.tsx                    # /friends SSR 页面、导航项与 FriendApply Island（idle 水合）
    ├── island.ts                  # FriendApply Island（申请弹窗、Turnstile、表单提交）
    ├── island/
    │   ├── friend-avatar-upload.ts  # 头像 URL / 本地文件切换与预览
    │   └── friend-avatar-cropper.ts # 零依赖 Canvas 头像裁剪器
    ├── admin.ts                   # /friends 路由、侧边栏菜单与设置段注册
    └── admin/                     # FriendsPage、FriendEditorDialog、FriendsNoticeDialog 等
```

## 清单与能力声明

| 清单字段 | 值 |
| :--- | :--- |
| `id` | `friends` |
| `defaultEnabled` / `locked` | `true` / `false` |
| `ownedTables` | `["friends"]` |
| 入口文件 | `server: ./src/server.ts`、`ssr: ./src/ssr.tsx`、`admin: ./src/admin.ts`、`migrations: ./src/migrations.ts` |
| `islands` | `{ "FriendApply": "./src/island.ts" }` |
| `serverCapabilities.routes` | `["/v1/friends", "/v1/admin/friends"]` |
| `serverCapabilities.publicReadRoutes` | `["/v1/friends"]` |
| `serverCapabilities.events` | `["sitemap:urls", "analytics:overview-batch", "admin:settings-sections"]` |
| `serverCapabilities.services` | `["mcp", "resources", "cron", "notifier"]` |
| `serverCapabilities.requiresServices` | `["turnstile"]` |
| 服务端 DI `inject` | 必需：`["router", "cron"]`；可选：`["notifier", "mcp", "turnstile"]`（以及 `apply` 内可选注入 `resources`） |
| SSR DI `inject` | 必需：`["ssr"]`；可选：`["ssrMedia"]` |
| Admin DI `inject` | `["admin"]` |

**Cron、通知事件与配置段**：
- **Cron 任务**：`friends:health`，定时巡检已通过友链的可达性。
- **通知事件**：`friend.applied`（内置 `zh-CN` / `zh-TW` / `en` / `ja` 四语言默认模板，变量：`siteName`、`title`、`author`、`description`、`content`、`siteUrl`、`url`、`status`、`statusLabel`、`adminUrl`、`timestamp`）。
- **配置段**：`id: "friends"`，同时读写 `friends.config`（`{ autoAccept: boolean }`，非公开）与 `friends.notice`（`{ noticeMd, noticeHtml }`，公开，写入时自动将最多 10,000 字的 Markdown 编译为清洗后的 HTML）。

## HTTP API 与 MCP 工具

### HTTP API

| 方法 | 路径 | 权限 / 鉴权 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/friends` | 公开 | 获取已审核通过的友链列表 |
| `POST` | `/api/v1/friends/apply` | 公开（限流 15 次/60s，管理员跳过） | 提交友链申请；支持 JSON 或 `multipart/form-data`（`avatarFile` ≤ 2MB）；非管理员校验 Turnstile；根据 `autoAccept` 置为 `approved` 或 `pending` |
| `GET` | `/api/v1/admin/friends` | `friends:manage` | 列出所有友链；支持 `status` 筛选与分页 |
| `POST` | `/api/v1/admin/friends` | `friends:manage` | 管理员直接新增友链并同步 `media:sync-references`（`refKind: "friend"`） |
| `POST` | `/api/v1/admin/friends/check-health` | `friends:manage` | 手动触发一次批量可达性健康检查 |
| `POST` | `/api/v1/admin/friends/batch` | `friends:manage` | 批量执行 `approve`、`reject` 或 `delete` |
| `POST` | `/api/v1/admin/friends/localize-avatars` | `friends:manage` | 将指定友链的外链头像抓取并转存到本站媒体库（自动跳过已本地化地址） |
| `PATCH` | `/api/v1/admin/friends/:id` | `friends:manage` | 更新友链信息、排序或状态，并重新同步头像媒体引用 |
| `DELETE` | `/api/v1/admin/friends/:id` | `friends:manage` | 删除友链并清理其 `media_references` |

### MCP 工具

| 工具名称 | 变更操作 | 所需权限 | 说明 |
| :--- | :---: | :--- | :--- |
| `list_friends` | 否 | `friends:manage` | 按可选 `status` 分页列出友链 |
| `create_friend` | 是 | `friends:manage` | 创建一条新友链（必填 `name`、`siteUrl`、`avatarUrl`） |
| `update_friend` | 是 | `friends:manage` | 按 ID 更新友链名称、链接、头像、简介或状态 |
| `delete_friend` | 是 | `friends:manage` | 按 ID 删除友链 |

## 数据库表与迁移

迁移文件：`src/migrations.ts`（`0001_init_friends.sql`）。在后台 Purge 清理该插件时，宿主自动删除 `friends` 表。

### `friends`

| 列名 | 类型与约束 | 说明 |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | 友链 ID |
| `name` / `description` | `TEXT NOT NULL` / `TEXT DEFAULT ''` | 站点名称与简介 |
| `avatar_url` / `site_url` / `rss_url` | `TEXT` | 头像地址（`/blob/` 或 `http(s)://`）、站点地址与可选 RSS 地址 |
| `user_id` | `INTEGER REFERENCES users(id) ON DELETE SET NULL` | 提交申请时的登录用户 ID（访客为 `NULL`） |
| `status` | `TEXT DEFAULT 'pending' NOT NULL` | 审核状态：`pending`、`approved`、`rejected` |
| `health_status` | `TEXT DEFAULT 'unknown' NOT NULL` | 健康状态：`unknown`、`healthy`、`unreachable` |
| `last_checked_at` | `TEXT` | 最近一次健康检查时间戳 |
| `sort_order` | `INTEGER DEFAULT 0 NOT NULL` | 排序权重（升序优先） |
| `created_at` / `updated_at` | `TEXT NOT NULL` | ISO-8601 UTC 时间戳 |

索引：`friends_status_order_idx (status, sort_order, created_at)`。

## SSR 页面、Island 与管理后台扩展

- **SSR 导航项**：向主导航注册 `/friends`（`order: 30`，文案键 `nav.friends`）。
- **SSR 页面（`friends`）**：
  - 匹配 `/friends`，调用 `fetchFriendsPageFast`（可选接入 `ssrMedia.fetchVariants`）加载已通过友链与编译后的申请须知 `noticeHtml`。
  - 以 `hydrate: "idle"` 渲染 `FriendApply` Island，并作为 `slots.friendApply` 传递给 `theme.pages.Friends({ model: { site, friends, noticeHtml }, slots, render })`（未实现时提供 `theme.Layout` 回退页）。
- **客户端 Island（`FriendApply` → `src/island.ts`）**：
  - Props：`{ locale: SupportedLocale, turnstileSiteKey?: string }`。
  - 提供申请按钮与弹窗表单，内置 Canvas 头像裁剪（`friend-avatar-cropper.ts`）、头像 URL/上传模式切换（`friend-avatar-upload.ts`）及 Turnstile 验证，根据是否暂存图片自动选择 `multipart/form-data` 或 JSON 提交至 `/api/v1/friends/apply`。
- **管理后台扩展（`src/admin.ts`）**：
  - 注册 `/friends` 路由与侧边栏菜单 `friends`（`section: "content", order: 40`）。
  - 向 `settings:sections` 注册 `friends-settings`（`order: 40`，自动通过开关与友链公告编辑）。
- **Declarative Resource（`@openrin/edge-core/resources`）**：
  - 在服务端通过 `resources.register("friends", { id: "links", permission: "site:manage", ... })` 注册声明式表格与表单元数据，包含按 `name`/`site_url` 搜索、按 `status` 过滤以及 `approve`/`reject` 批量操作。

## 扩展点与代码示例

### 示例 1：在自定义插件中参考 `friends` 注册 Declarative Resource

```ts
import type { ResourceRuntimeService } from "@openrin/edge-core/resources";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";

export default defineServerPlugin({
  id: "sponsors",
  name: "Sponsors",
  apply(ctx) {
    ctx.inject(["resources"], (resCtx) => {
      const resources = resCtx.require("resources") as ResourceRuntimeService;
      resCtx.onDispose(
        resources.register("sponsors", {
          id: "list",
          label: "Sponsors",
          permission: "site:manage",
          source: { kind: "d1-table", table: "sponsors", defaultSort: { field: "sort_order", dir: "asc" } },
          columns: [
            { key: "name", label: "Name", searchable: true, sortable: true },
            { key: "site_url", label: "URL", type: "url" },
          ],
          form: {
            fields: [
              { key: "name", label: "Name", type: "string", required: true },
              { key: "site_url", label: "Site URL", type: "url", required: true },
            ],
          },
          invalidateTags: ["sponsors:list"],
        }),
      );
    });
  },
});
```

### 示例 2：在自定义主题中渲染友链页与 `friendApply` 插槽

```tsx
/** @jsxImportSource @openrin/jsx */
import { type RinTheme, raw } from "@openrin/theme-sdk";

export const theme: RinTheme = {
  // ...Layout 与其他页面
  pages: {
    Friends({ model, slots, render }) {
      const Layout = theme.Layout;
      return (
        <Layout site={model.site} render={render} headerActions={slots.headerActions} title="Friends">
          {model.noticeHtml ? <div class="friends-notice">{raw(model.noticeHtml)}</div> : null}
          <div class="friends-grid">
            {model.friends.map((f) => (
              <a key={f.id} href={f.siteUrl} target="_blank" rel="noopener noreferrer">
                <img src={f.avatarUrl} alt={f.name} />
                <strong>{f.name}</strong>
              </a>
            ))}
          </div>
          {slots.friendApply}
        </Layout>
      );
    },
  },
};
```
