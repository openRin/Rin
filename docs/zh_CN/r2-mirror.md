# 静态页面加速

绑定自己的域名后，可以开启静态页面加速：Rin 会将公开页面预渲染为静态 HTML 存入 Cloudflare R2，实现静态站级访问速度、近零数据库读取，且公开访问不再消耗 Worker 请求额度。

## 哪些走 CDN 直出，哪些走 Worker

| 请求类型 | 实际链路 | Worker 消耗 |
| :--- | :--- | :---: |
| 公开文章、首页、归档、订阅源、`sitemap.xml` | Cloudflare CDN → `SITE_BUCKET`（R2） | **0 次** |
| 前端样式脚本（`/assets/*`、`/fonts/*`）与后台静态文件（`/admin/*`） | Workers Static Assets（`ASSETS`，`immutable`） | **0 次** |
| 后台操作、搜索、评论提交、`/api/*`、`/blob/*` | `@openrin/web-host` Worker | 按需触发 |

> [!NOTE]
> 前端构建产物与管理后台静态文件直接由 Cloudflare 免费的 Workers Static Assets 分发，部署时不再向 R2 重复上传任何前端静态资源。访问尚未完成首次生成的站点时，系统会自动跳转 `/admin/setup`。

## 自动增量更新 vs 手动全量刷新

| 触发场景 | 更新方式 | 说明 |
| :--- | :--- | :--- |
| 发布、编辑或删除文章 | 自动增量同步 | 后台队列仅重绘受影响页面与订阅源 |
| 新评论、动态或友链变更 | 自动增量同步 | 无须站长手动干预 |
| 重新部署且前端资源哈希变化 | 自动后台刷新 | 哈希未变时自动跳过 |
| 切换主题、修改站点设置、开关模块、调整缓存策略、批量导入 | 合并提示「待刷新」 | 避免频繁全量重建；全部调完后点击右下角 **立即刷新静态缓存** 一次性重建 |

## 严格隔离两个 R2 桶

> [!WARNING]
> `SITE_BUCKET` 会以 `text/html` 直接在主站域名上返回页面，**绝不能**用于存放用户上传的图片或附件，否则会带来同源跨站脚本（XSS）风险。

- **`SITE_BUCKET`**（绑定主站域名，如 `blog.example.com`）：仅存放预渲染 HTML、订阅源、站点地图与同步元数据。
- **`MEDIA_BUCKET`**（绑定独立媒体域名，如 `media.example.com`，或通过 `/blob/*` 代理）：仅存放上传的图片和附件，HTML、XML 和 SVG 文件会自动以附件下载形式返回。

Rin 在运行时、部署脚本和后台保存存储域名时都会自动校验，防止误用同一个桶或域名。

## 开启与同步

1. 参考 [部署指南](./guide/deploy.md)，在仓库 **Actions → Variables** 中添加 `SITE_DOMAIN=blog.example.com`（如需显式指定来源可加 `SITE_ORIGIN=https://blog.example.com`）并重新部署。
2. 首次上线或批量导入后，进入 **站点设置 → 静态页面加速** 点击 **立即生成静态缓存**（或调用 `POST /api/v1/admin/mirror/sync`）。
3. 后续升级部署若前端资源哈希变化，后台会自动异步刷新静态 HTML，无需手动上传资源。

> [!TIP]
> 新绑定的 R2 自定义域名在最初 1 到 5 分钟内可能短暂出现 `Error 1014` 或 `InternalError`，等边缘证书签发完成后刷新即可。

如需了解 Queue 分片任务、一次性 Nonce 校验与 R2 元数据契约等开发者细节，请参阅 [博客插件目录：静态页面加速](./catalog/r2-mirror.md)。
