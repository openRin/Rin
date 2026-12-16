# R2 写穿透镜像

绑定自己的域名后，**R2 Write-Through Mirror** 可以让所有公开阅读流量直接走 **Cloudflare CDN + R2**——**0 次 Worker 请求**，只有后台、搜索和写入才经过 `/api/*`。

---

## 为什么推荐开启？

| 对比项 | 仅 Worker + D1 | 传统 CI 预渲染 | R2 写穿透镜像 |
| :--- | :--- | :--- | :--- |
| **读流量 Worker 消耗** | 每次访问消耗 1 次 | 0 次 | **0 次**（Free Tier 可扛高并发） |
| **发布 / 改字生效** | 即时 | 等 30–90 秒 CI 重建 | **~20ms 增量写穿透** |
| **删文 / 撤稿一致性** | 即时 | 容易残留静态旧页 | **即时 `R2.delete()`，无残留** |
| **部署复杂度** | 仅需 Worker + D1 | 构建期要远程 DB 凭证 | **零构建期数据库凭证** |

---

## 工作原理

- **99.9% 的阅读流量**：访客 → Cloudflare CDN → 未命中时由 Transform Rule 自动补全 `/index.html` 并从 `SITE_BUCKET`（R2）直出。
- **0.1% 的写入流量**：后台/评论/MCP → `/api/*` Worker 写入 D1 → `ctx.waitUntil()` 只重渲染受影响的页面写入 `SITE_BUCKET`（删文/撤稿同步 `R2.delete()`）。
- **空库自动引导**：第一次访问尚未同步的站点时，会自动跳转到 `/admin/setup` 初始化向导。

---

## 双桶安全隔离（防同源 XSS）

> [!WARNING]
> `SITE_BUCKET` 直接以 `text/html` 对外提供主站页面，**绝对不能**用来存放用户上传的图片或附件。

| 桶绑定 | 推荐域名 | 存放内容与限制 |
| :--- | :--- | :--- |
| **`SITE_BUCKET`** | `blog.example.com` | 仅存放渲染后的 HTML、Feed、Sitemap 与前端静态资源 |
| **`MEDIA_BUCKET`** | `media.example.com`（或 `/blob/*`） | 仅存放上传媒体；HTML/XML/SVG 自动降级为 `attachment` 下载 |

Rin 在运行时、部署脚本（`bun run deploy`）和后台保存 `s3AccessHost` 时都会做三层校验，防止误把两个角色绑到同一个桶或同一个域名。

---

## 开启与维护

- **一键开启**：在 [部署指南](./guide/deploy.md) 中添加 `SITE_DOMAIN=blog.example.com`，重新部署一次即可自动建桶、绑域名并下发缓存规则。
- **全量重建**：首次上线或批量导入后，到 **管理后台 → 站点设置** 点击 **立即同步镜像**（或调用 `POST /api/v1/admin/mirror/sync`）。
- **单独同步静态资源**：`SITE_DOMAIN=blog.example.com bun run mirror:sync-assets`。

> [!TIP]
> 新绑定的 R2 Custom Domain 在最初 **1–5 分钟**内可能短暂出现 `Error 1014` 或 `InternalError`，等 Cloudflare 边缘证书初始化完刷新即可。
