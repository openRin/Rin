# 静态页面加速

绑定自己的域名后，可以开启静态页面加速，将公开页面预渲染为静态 HTML 存入 Cloudflare R2，实现静态站级访问速度、近零数据库读取，且公开访问不再消耗 Worker 请求额度。

## 工作原理

开启静态页面加速后，公开页面（文章、归档、RSS/Atom/JSON 订阅与 `sitemap.xml`）会预渲染成静态 HTML 存放在名为 `SITE_BUCKET` 的 R2 存储桶里，通过 Cloudflare CDN 直接分发；而前端构建产物（`/assets/*`、`/fonts/*`）与管理后台（`/admin/*`）直接交由 Cloudflare 免费且无限额的 **Workers Static Assets（`ASSETS`）** 边缘直出（自带 `Cache-Control: public, max-age=31536000, immutable`，消耗 **0 次 Worker 请求**、**0 次 R2 读取**），部署时不再向 R2 重复上传任何前端静态资源文件。读者打开博客时直接拿到静态 HTML 与边缘静态资源，只有动态管理操作、搜索、评论提交、`/api/*` 和 `/blob/*` 才会经过 Worker。

当你在后台发布、编辑或删除文章，或收到新评论、更新动态与友链时，任务队列（`TASK_QUEUE`）会自动**增量更新**受影响的页面到 R2。每次重新部署时，部署钩子会自动计算 `assets/` 与 `fonts/` 的内容指纹：若前端资源哈希发生变化，会通过写入 R2 的一次性随机 Nonce 自动调用 `POST /api/v1/mirror/deploy-refresh`（零额外密钥），在后台分片刷新所有已缓存 HTML；若指纹未变则自动跳过。而切换主题、修改站点设置、开关功能模块、调整静态缓存策略、批量导入或重写存量媒体链接等**全站级改动**，不会每次自动触发全量重建，而是写入 `_rin_mirror_dirty.json` 并在响应头返回 `X-Rin-Mirror-Rebuild-Required: 1`，后台右下角浮动提示会显示「待刷新」——你可以先连续调完所有配置，再点击 **立即刷新静态缓存** 一次性触发后台分片全量重建（`mirror:render-batch` → `mirror:finalize`），且具备并发时间戳保护（重建期间若有新改动不会误清脏标记）。

如果访问一个尚未完成初始化生成的站点，系统会自动跳转到 `/admin/setup` 引导初始化。

## 两个 R2 桶的隔离

> [!WARNING]
> `SITE_BUCKET` 会以 `text/html` 直接对主站域名提供页面，绝对不能用来存放用户上传的图片或附件，否则会有跨站脚本（XSS）风险。

- `SITE_BUCKET`（绑定主站域名，如 `blog.example.com`）：仅存放预渲染后的 HTML、订阅源、Sitemap 与同步元数据（前端静态资源与管理后台已由 Workers Static Assets 直出，无需写入 R2）。
- `MEDIA_BUCKET`（绑定独立媒体域名，如 `media.example.com`，或通过 `/blob/*` 代理）：只存放上传的图片和附件，HTML、XML 和 SVG 文件会自动以附件下载形式返回。

Rin 在运行时、部署脚本和后台保存存储域名时都会做检查，防止两个角色误用到同一个桶或同一个域名。

## 开启与同步

1. 参考 [部署指南](./guide/deploy.md)，在环境变量中加入 `SITE_DOMAIN=blog.example.com`（如需显式指定完整站点来源，也可同时配置 `SITE_ORIGIN=https://blog.example.com`）并重新部署一次。部署脚本会自动创建 R2 桶、绑定自定义域名、配置 Worker 路由（`/api/*`、`/blob/*`、`/assets/*`、`/fonts/*`、`/admin/*`）以及 Zone 转换与缓存规则。
2. 首次上线或批量导入内容后，进入 **站点设置** 点击 **立即生成静态缓存**（也可以调用 `POST https://blog.example.com/api/v1/admin/mirror/sync`）完成全量生成。
3. 后续升级或修改主题/前端资源并重新部署时，系统会自动检测客户端资源哈希变化并在后台异步刷新静态 HTML，无需手动同步静态资源。

> [!TIP]
> 新绑定的 R2 自定义域名在最初 1 到 5 分钟内可能短暂出现 `Error 1014` 或 `InternalError`，等 Cloudflare 边缘证书签发完成后刷新即可。
