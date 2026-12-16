# R2 写穿透镜像

**R2 Write-Through Mirror** 是 Rin 面向 Cloudflare Free Tier 设计的零请求读架构：公开阅读流量由 **Cloudflare CDN + R2** 直接返回（**0 次 Worker 请求**），仅后台管理、搜索与写操作经由 Worker `/api/*` 处理。

---

## 核心优势

| 维度 | 传统 Worker + D1 SSR | Hybrid SSG（CI 预渲染） | R2 Write-Through Mirror |
| :--- | :--- | :--- | :--- |
| **读流量 Worker 消耗** | 每次访问（含缓存命中）消耗 1 次 | 0 次 | **0 次**（Free Tier 可扛百万级 PV/天） |
| **发布 / 改字生效** | 即时 | 需等待 30–90 秒 CI 重建 | **~20ms 实时写穿透** |
| **删文 / 撤稿一致性** | 即时 | 存在静态死尸直到重建完成 | **即时 `R2.delete()`，无静态死尸** |
| **TTFB 与 D1 负载** | 需进 Worker isolate | 边缘直出，0 D1 读 | **边缘直出，0 冷启动、0 D1 读** |
| **部署与凭证耦合** | 仅需 Worker + D1 | CI 构建期需远程 D1 凭证 | **零构建期 D1 凭证** |

---

## 工作原理

```text
读路径（99.9% 流量 · 0 Worker 请求）:
  访客 / 爬虫 / RSS ──▶ Cloudflare CDN (Cache Rule)
                           ├─ HIT  ──▶ 直接返回（0 R2 Class B）
                           └─ MISS ──▶ Transform Rule 补全 /index.html ──▶ SITE_BUCKET (R2)

写路径（0.1% 流量 · 仅挂载 /api/*）:
  后台 / 评论 / MCP ──▶ blog.example.com/api/* ──▶ Rin Worker ──▶ 写 D1
                                                      └─ ctx.waitUntil() 增量同步:
                                                           ├─ 复用 SSR 渲染受影响页面 -> SITE_BUCKET.put()
                                                           ├─ 删文 / 改 Slug / 撤稿 -> SITE_BUCKET.delete()
                                                           └─ 更新 _rin_mirror_manifest.json (+ 可选 Zone Purge)
```

1. **Free Plan 无正则边缘重写**：部署脚本自动下发 3 条无正则 Transform Rules（处理 `/admin/*` SPA 回退、`/` 尾部斜杠及 `/post/hello` Clean URL 补全 `index.html`）与 1 条 Cache Rule（按源站 `Cache-Control` 缓存 HTML 与静态资源）。
2. **增量写穿透（`apps/web/src/lib/r2-mirror.ts`）**：
   - **文章增删改**：仅重渲染该文章（含多语言路径）、首页/分页、归档、标签、Feed 与 `sitemap.xml`；若文章被删除、撤稿或更改 Slug，通过 `_rin_mirror_manifest.json` 精确定位并 `R2.delete()` 旧对象。
   - **评论审核/删除**：仅刷新对应文章页的 HTML。
   - **动态 / 友链 / 站点设置**：按变更范围局部或全量刷新，非公开接口（媒体上传、统计上报等）自动跳过。
3. **空库引导**：首次部署若 `SITE_BUCKET` 尚无 `index.html`，部署脚本自动写入跳转 `/admin/setup` 的引导页，访问根域名即可直达初始化向导。

---

## 双桶安全隔离（防同源 XSS）

由于 `SITE_BUCKET` 直接以 `text/html; charset=utf-8` 对外提供主站服务，用户上传的媒体文件绝不能与主站 HTML 处于同一存储桶或同一域名下。Rin 在四层强制实施双桶隔离：

| 角色 | 绑定名 | 推荐域名 | 用途与安全策略 |
| :--- | :--- | :--- | :--- |
| **静态镜像桶** | `SITE_BUCKET` | `blog.example.com` | 仅存放服务端渲染的 HTML、Feed、Sitemap 与构建静态资源 |
| **媒体资源桶** | `MEDIA_BUCKET` | `media.example.com`（或 `/blob/*`） | 仅存放用户上传文件；HTML/XML 自动降级为 `attachment`，SVG 强制 `attachment` |

- **运行时隔离**：`resolveMirrorBucket` 与 `resolveR2Bucket` 严格互斥，若误将同一 R2 实例同时绑定给两者的角色，镜像自动拒绝启用。
- **部署期拦截**：`assertDistinctMirrorBucket` 在 `bun run deploy` 阶段校验 `SITE_BUCKET` 与媒体桶不能指向同名 R2 存储桶。
- **后台校验**：绑定 `SITE_BUCKET` 后，后台保存 `s3AccessHost` 时若与主站域名同源会直接返回 `400` 拦截。

---

## 快速开启与日常维护

- **开启方式**：在 [部署指南](./guide/deploy.md) 中配置 `SITE_DOMAIN=blog.example.com` 并执行 `bun run deploy`，即可自动完成建桶、绑定 Custom Domain、配置规则与资源上传。
- **首次与全量重建**：初始化或大批量导入数据后，在 **管理后台**（仪表盘或 **站点设置**）点击 **立即同步镜像** / **重新全量同步**（自动化脚本亦可调用 `POST /api/v1/admin/mirror/sync`）。
- **域名首次初始化提示**：新绑定的 R2 Custom Domain 在生效后的 **1–5 分钟**内可能短暂出现 `Error 1014` 或 `InternalError`，等待 Cloudflare 边缘路由与证书初始化完成刷新即可。
- **单独同步静态资源**：`SITE_DOMAIN=blog.example.com bun run mirror:sync-assets`。
