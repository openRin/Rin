# 运维最佳实践

本指南总结了 Rin 在 Cloudflare Workers + D1 + Queue 免费版上长期稳定运行的推荐配置与日常运维经验。

## 免费版资源优化

Rin 默认无需任何付费绑定即可运行，按以下方式配置可进一步压低 Worker 请求数与 CPU 耗时：

1. **开启静态页面加速（`SITE_BUCKET`）**
   - 绑定自定义域名并设置 `SITE_DOMAIN` 后，公开文章、归档、RSS 和 Sitemap 会预渲染为静态 HTML 存入 Cloudflare R2 并由 CDN 直接返回，不消耗每日 Worker 请求额度。
   - 只有后台操作、搜索、评论提交与 `/api/*` 请求会触发 Worker。
2. **将 D1 建在离主要读者最近的地区**
   - 自动部署脚本默认将新建 D1 放在亚太地区（`D1_LOCATION=apac`），也可通过 `D1_LOCATION=wnam|enam|weur|eeur|apac|oc` 指定其他地区。
   - 如果此前误建在较远地区，可通过官方独立插件 `openRin/plugin-db-migrator#main` 在线迁移（详见 [部署指南](./deploy.md)）。
3. **保持队列批处理为单条模式（`max_batch_size: 1`）**
   - `TASK_QUEUE` 推荐设置 `max_batch_size: 1`，确保静态页面预渲染、AI 摘要与批量翻译在 Cloudflare 免费版 10ms CPU 时间上限内稳定执行。
4. **按需裁剪内置插件（`RIN_BUILTIN_PLUGINS`）**
   - 如果你的博客不需要动态、友链或统计图表，可通过构建变量 `RIN_BUILTIN_PLUGINS` 只打包实际使用的插件，进一步缩小 Worker 产物体积与冷启动时间。
   - `ai-summary` 默认处于关闭状态，仅在需要自动摘要时再到 **管理后台 → 功能模块** 开启。

---

## 缓存与内容新鲜度策略

在 **管理后台 → 站点设置 → 静态缓存策略** 中，建议根据资源特性分别设置策略：

| 资源类型 | 推荐策略 | 原因 |
| :--- | :--- | :--- |
| **HTML 页面**（`html`） | `no-cache`（默认） | 让浏览器和边缘节点在命中 R2 时校验新鲜度；发布新文章或审核评论后，读者刷新即可看到最新页面，无需等待长 TTL 过期 |
| **订阅源与 Sitemap**（`feeds`） | `public, max-age=300, s-maxage=600` | RSS / Atom / Sitemap 允许 5–10 分钟短缓存，减少高频抓取压力 |
| **静态媒体资源**（`media`） | `public, max-age=31536000, immutable` | 带内容指纹的资源与图片长期强缓存，最大化命中浏览器与 CDN 缓存 |

> [!TIP]
> 主题切换、站点设置或批量导入等全站级改动会标记静态页面缓存为「待刷新」，全部调完后点击右下角提示中的 **立即刷新静态缓存** 即可一次性重建。

---

## 安全与防垃圾清单

1. **严格隔离两个 R2 桶（`SITE_BUCKET` 与 `MEDIA_BUCKET`）**
   - `SITE_BUCKET` 绑定主站域名并以 `text/html` 直接提供页面，**绝不能**用于存放用户上传的图片或附件，否则会引入跨站脚本（XSS）风险。
   - `MEDIA_BUCKET` 应绑定独立媒体域名（如 `media.example.com`），HTML/XML/SVG 文件会自动以附件下载形式返回。
2. **开启 Cloudflare Turnstile 人机验证**
   - 在 **站点设置 → 安全验证** 填入 Turnstile `Site Key` 与 `Secret Key`，可同时保护公开评论表单与友链自助申请表单。
3. **按需开启评论审核**
   - 如果站点收到垃圾评论，在 **站点设置 → 评论** 开启 **需要审核**（`comments.requireApproval`），并在 **管理后台 → 通知** 配置 Webhook 或邮件渠道及时接收待审提醒。
4. **遵循最小权限原则管理 API / MCP 令牌**
   - 仅用于日常写作或 AI 助手草稿投递的 `rin_pat_*` 令牌，优先授予 `author` 角色而非 `admin` 角色；不再使用的令牌及时在 `/admin/tokens` 吊销。
5. **定期导出 `.zip` 归档备份**
   - 定期在 **管理后台 → 内容导入** 导出或留存 `.zip` 完整归档，便于灾难恢复或跨账号迁移。

---

## 内容与媒体工作流建议

- **多语言写作顺序**：先使用站点默认语言（`defaultLocale`）完成正文校对并发布，再在文章编辑器或文章列表使用 **AI 批量翻译** 补全其他语言版本，避免反复修改引发重复翻译开销。
- **列表展示策略**：如果并非每篇文章都立即提供全部语言版本，可在 **站点设置 → 多语言** 勾选 **在列表中显示未翻译文章**（`showUntranslatedInList`），避免其他语言访客看到空列表。
- **统一图片裁剪与规格**：上传站点头像、圆角 WebP Favicon（256px）以及文章封面时，优先使用内置 `RinImageUpload` 裁剪器直接输出适配比例与压缩格式。
- **定期清理未引用媒体**：删改草稿或替换封面后，定期进入 **管理后台 → 媒体库**（`/admin/media`）筛选 **未使用** 资源并执行 **清理未使用媒体**，避免冗余文件占用对象存储空间。

---

## 常见问题排查速查

| 现象 | 常见原因 | 处理方式 |
| :--- | :--- | :--- |
| 绑定 R2 自定义域名后访问报错 `Error 1014` 或 `InternalError` | Cloudflare 边缘 SSL 证书仍在签发初始化 | 正常现象，等待 1–5 分钟后刷新即可恢复 |
| 发布文章后公开站点仍显示旧内容 | 静态页面缓存尚未同步完成，或自定义了过长的 `html` 缓存 | 检查 `TASK_QUEUE` 是否正常消费；在 **站点设置** 将 `html` 缓存策略保持为 `no-cache`，必要时点击 **重新全量生成** |
| 数据库读写延迟偏高 | D1 创建在了距离主要用户较远的地区 | 安装 `openRin/plugin-db-migrator#main` 将数据迁移至目标地区（如 `apac`），详见 [部署指南](./deploy.md) |
| 发布文章后没有自动生成 AI 摘要 | `ai-summary` 插件默认关闭，或未配置 AI 提供方 | 在 **管理后台 → 功能模块** 启用 `ai-summary` 并开启 `autoSummarizeOnPublish`，同时在 **站点设置 → AI** 确认 `AI` 绑定或外部 API 可用 |
| 无法上传大图片或直传失败 | 未绑定 `MEDIA_BUCKET` 或未配置 S3 兼容存储的 CORS / 访问域名 | 检查 `MEDIA_BUCKET` 绑定及 `s3AccessHost`（如 `https://media.example.com`），确保使用单独域名而非主站域名 |
