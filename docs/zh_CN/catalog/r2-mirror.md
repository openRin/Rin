# 静态页面加速

> 站长概览、开启步骤与常见问题请先阅读 **[静态页面加速使用指南](../r2-mirror.md)**；本页聚焦插件后台策略配置与开发者钩子/队列参考。

`r2-mirror` 在 Worker 绑定 `SITE_BUCKET` 后将公开页面预渲染为静态 HTML 存入 Cloudflare R2，实现静态站级访问速度并大幅降低 D1 读取消耗。

**插件 ID**：`r2-mirror` · **默认启用**：是 · **后台入口**：设置 → 静态页面加速 · **可选绑定**：`SITE_BUCKET`、`TASK_QUEUE`

- **精准增量同步**：编辑文章、评论、动态或友链时仅入队增量重渲染受影响页面，绝不误触发全站重建。
- **全站脏标记提示**：仅主题、站点设置等全局变更会写入脏标记并在后台右下角浮层提示管理员一键全量重建。
- **零密钥部署自动刷新**：部署时若静态资源哈希变化，可通过一次性 Nonce 触发后台全量刷新。


## 界面预览

![站点设置中的静态页面加速状态与缓存策略配置](/screenshots/plugin-r2-mirror-admin.webp)

## 后台设置项

在 **管理后台 → 设置** 中，本插件注册了两个配置区块：

- **静态页面加速（`site-mirror`）**：查看 `SITE_BUCKET` 绑定状态、已缓存页数、缓存纪元、当前同步进度，以及手动触发 **全量重建**。
- **缓存策略（`r2-cache`）**：配置写入 R2 的页面与静态资产 `Cache-Control` 响应头策略（持久化于 `site_settings` 键 `r2.cache`），保存后自动刷新元缓存。

<details>
<summary>开发者参考（Worker 钩子、HTTP API、队列、R2 Key 与 cache-scope）</summary>

### Worker 生命周期钩子（`worker-hooks.ts`）

插件通过 `package.json` 导出 `./types`、`./mirror` 与 `./mirror-hooks`，接入 `@openrin/web-host`：

1. `onApiKernelInit: registerMirrorKernelService` — 注册 `mirrorSync` 服务供管理接口触发异步全量同步。
2. `onAfterApiMutation: handleMirrorAfterApiMutation` 通过 `_rin_mirror_deps.json` 查找使用了变更数据的页面。草稿编辑、仅涉及待审核内容的操作和纯后台设置变更会跳过渲染。
   - 内容变更只刷新受影响的页面。仅修改正文时，等编译完成后再刷新。
   - 路由结构变化时，对比当前路由和上次清单，渲染新增页面、依赖命中的页面和受影响的归档分页（含上级分类）。即使没有页面需要渲染，也会删除已失效的路由。
   - 全局变更、清单为空、依赖索引缺失或损坏、合并后任务过大时，触发全量重建。各语言的分页遵循本站的未翻译文章显示设置。
3. `onQueueBatch: handleMirrorQueueBatch` — 消费 `mirror:sync`、`mirror:render-batch`、`mirror:finalize`，并监听 `entries:compile-translation` 与 `media:rewrite-urls`。

### HTTP API

| 方法 | 路径 | 权限 / 鉴权 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/admin/mirror/status` | `site:manage` | 返回绑定状态、页数、纪元、任务进度（超 120s 自动超时）与 `needsRebuild` |
| `POST` | `/api/v1/admin/mirror/sync` | `site:manage` | 触发全量重建（`?background=1` 返回 `202`） |
| `POST` | `/api/v1/mirror/deploy-refresh` | 一次性 `X-Rin-Deploy-Nonce` | 常量时间校验 `_rin_mirror_deploy_nonce.json` 后即删并异步全量重建（返回 `202`，`cache-scope: none`） |

### 队列任务

| 任务 `type` | 作用 |
| :--- | :--- |
| `mirror:sync` | 按站点来源合并路径和结构变更。队列写入或 D1 书签不一致时使用 `first-primary`。合并后超过 16,384 个 UTF-8 字节的任务改为全量重建。 |
| `mirror:render-batch` | 并行渲染分片 `paths` 写入 R2 与回执；全部完成后经原子锁触发一次 `mirror:finalize` |
| `mirror:finalize` | 汇总回执、批量删除旧 Key、更新清单、清除脏标记并执行 Zone Cache Purge |

后台任务按代次串行发布，发布期间的新变更可排入后续任务。合并的任务在清单和依赖索引写入后才结束。发布任务连续十分钟未更新进度时，等待中的任务可以接手并全量重建。重试失败任务会保留较新的变更。队列处理完成前，直接访问 R2 仍可能看到旧版本。

### R2 对象键与元数据文件

- **路径映射**：`/` → `index.html`；`/post/hello` → `post/hello/index.html`；`/en/archive` → `en/archive/index.html`；`robots.txt`、`sitemap.xml`、`sitemap.xsl`、`rss.xml`、`atom.xml`、`feed.json`（含语言前缀）保持原路径。
- **元数据**：`_rin_mirror_manifest.json`、`_rin_mirror_deps.json`、`_rin_mirror_summary.json`、`_rin_mirror_dirty.json`、`_rin_mirror_assets_hash.json`、`_rin_mirror_deploy_nonce.json`（5 分钟 TTL）。

### 自定义插件控制缓存作用域

请统一使用 `@openrin/server/cache-scope` 强类型辅助函数（避免手写裸响应头）：

```ts
import {
  cacheScopeMiddleware,
  resourceCacheScope,
  setCacheScope,
  skipD1Bookmark,
} from "@openrin/server/cache-scope";

app.use("*", cacheScopeMiddleware("none"));
setCacheScope(c, resourceCacheScope("entry", entryId));
setCacheScope(c, resourceCacheScope("entry", entryId), { deferStaticSync: true });
skipD1Bookmark(c);
```

</details>
