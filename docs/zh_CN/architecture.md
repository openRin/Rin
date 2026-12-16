# 架构说明

Rin 跑在 **Cloudflare Workers + D1** 上。核心思路很简单：**静态资源免费直出、底层微内核保持极简、博客功能全部插件化。**

---

## 工作区一览

| 层级 | 包 / 目录 | 负责什么 |
| :--- | :--- | :--- |
| **基础契约** | `contracts` / `i18n` / `markdown` / `db` / `ui` | DTO 与校验器、四语种字典、Markdown 渲染与消毒、D1 SQL 工具、Vue 3 UI 原语 |
| **微内核底座** | `plugin-kernel` / `edge-core` | 插件生命周期与依赖注入；D1、R2、队列、Static Engine、`<cf-live>`、声明式资源 |
| **博客领域** | `core` / `theme-sdk` / `theme-classic` / `server` | 权限与 Fast Reader、Sync Micro-JSX、内置 Classic 主题、`auth`/`entries`/`media` 与 10 个功能插件 |
| **应用入口** | `apps/web` / `apps/admin` | Worker 边缘网关 + SSR + 原生 TS Islands；Vue 3 管理后台（托管于 `/admin/`） |
| **自动化脚本** | `scripts/` | 插件拉取与代码生成、`bun run deploy` 一体化部署、R2 镜像同步、SDK 发布 |

> [!TIP]
> 社区主题（例如 [Shiue](https://github.com/openRin/theme-shiue)）托管在独立仓库，构建时通过 `RIN_PLUGINS` 静态打包进来，不会增加运行时网络请求。

---

## 一次请求怎么走？

1. **静态资源先走 CDN（0 Worker 请求）**
   `/assets/*`、`/fonts/*`、`/admin/`、`/admin/assets/*` 直接由 Workers Static Assets 返回，不消耗任何 Worker 配额。
2. **公开页面先查边缘缓存**
   HTML、RSS/Atom/JSON 与 `/sitemap.xml` 共用 `caches.default` 边缘缓存；命中直接返回，变更时通过 `cacheEpoch` 一键失效。
3. **动态片段走 `/_live/*`**
   静态壳子里的实时局部（如阅读统计）通过 `/_live/boot.js`、`/`_`live/batch` 与 `/_live/f` 按需刷新。
4. **API 与管理后台走 `ServerPluginHost`**
   `/api/v1/admin/resources/*` 自动处理声明式插件 CRUD；其余 `/api/*` 按路由懒加载对应插件，SSR 缓存未命中时才加载 `renderer-jsx` 与当前主题。

> [!NOTE]
> 不包含交互岛屿或代码增强的纯阅读页，会输出 **0 个 `<script type="module">` 标签**。

---

## 数据一致性与可选绑定

- **D1 读写分离**：读请求默认路由到最近的 D1 只读副本；写请求通过 `rin_d1_bm` Cookie 传递书签，保证“刚写完立刻能读到”。
- **单 RTT 批处理**：`@openrin/core/fast-reader` 把整页查询合并成一次数据库往返；缺省译文自动回退到主语言。
- **可选 Cloudflare 绑定**（`packages/server/src/cf-bindings.ts`）：在 Dashboard 绑定 **R2**、**Workers AI**、**Queues**、**Images**、**Rate Limiter** 或 **Analytics Engine** 后自动生效，不绑也能在 Free Tier 正常降级运行。
