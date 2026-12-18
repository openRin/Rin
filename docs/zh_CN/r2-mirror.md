# 静态页面加速

绑定自己的域名后，可以开启静态页面加速，将公开页面预渲染为静态 HTML 存入 Cloudflare R2，实现静态站级访问速度、近零数据库读取，且公开访问不再消耗 Worker 请求额度。

## 工作原理

开启静态页面加速后，公开页面（文章、归档、RSS 和 Sitemap）会预渲染成静态 HTML 存放在名为 `SITE_BUCKET` 的 R2 存储桶里，通过 Cloudflare CDN 直接分发。读者打开博客时直接拿到静态文件，只有管理后台、搜索、评论提交和 `/api/*` 请求才会经过 Worker。

当你在后台发布、编辑或删除文章，或收到新评论、更新动态与友链时，任务队列（`TASK_QUEUE`）会自动**增量更新**受影响的页面到 R2。而切换主题、修改站点设置、开关功能模块、调整静态缓存策略、批量导入或重写存量媒体链接等**全站级改动**，不会每次自动触发全量重建，而是写入 `_rin_mirror_dirty.json` 并在响应头返回 `X-Rin-Mirror-Rebuild-Required: 1`，后台右下角浮动提示会显示「待刷新」——你可以先连续调完所有配置，再点击 **立即刷新静态缓存** 一次性触发后台分片全量重建（`mirror:render-batch` → `mirror:finalize`），且具备并发时间戳保护（重建期间若有新改动不会误清脏标记）。

如果访问一个尚未完成初始化生成的站点，系统会自动跳转到 `/admin/setup` 引导初始化。

## 两个 R2 桶的隔离

> [!WARNING]
> `SITE_BUCKET` 会以 `text/html` 直接对主站域名提供页面，绝对不能用来存放用户上传的图片或附件，否则会有跨站脚本（XSS）风险。

- `SITE_BUCKET`（绑定主站域名，如 `blog.example.com`）：只存放预渲染后的 HTML、订阅源、Sitemap 和前端静态资源。
- `MEDIA_BUCKET`（绑定独立媒体域名，如 `media.example.com`，或通过 `/blob/*` 代理）：只存放上传的图片和附件，HTML、XML 和 SVG 文件会自动以附件下载形式返回。

Rin 在运行时、部署脚本和后台保存存储域名时都会做检查，防止两个角色误用到同一个桶或同一个域名。

## 开启与同步

1. 参考 [部署指南](./guide/deploy.md)，在环境变量中加入 `SITE_DOMAIN=blog.example.com` 并重新部署一次。部署脚本会自动创建 R2 桶、绑定自定义域名并配置缓存规则。
2. 首次上线或批量导入内容后，进入 **站点设置** 点击 **立即生成静态缓存**（也可以调用 `POST /api/v1/admin/mirror/sync`）完成全量生成。
3. 如需单独同步前端静态资源，可运行 `SITE_DOMAIN=blog.example.com bun run mirror:sync-assets`。

> [!TIP]
> 新绑定的 R2 自定义域名在最初 1 到 5 分钟内可能短暂出现 `Error 1014` 或 `InternalError`，等 Cloudflare 边缘证书签发完成后刷新即可。
