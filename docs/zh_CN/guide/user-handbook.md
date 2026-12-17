# 博主使用手册

本手册面向日常使用 Rin 写博客的站长与作者，按真实工作流介绍所有内置插件与按需启用插件的用法。所有界面路径均以管理后台（`/admin`）与公开站点（`/`）为准。

## 整体发布与分发工作流

在 Rin 中，文章发布、AI 异步处理与 R2 静态镜像更新都通过 `TASK_QUEUE` 在后台完成，不会阻塞后台保存操作：

```mermaid
flowchart LR
  Author["作者在后台发布/更新文章 (/admin/entries)"] --> D1["写入 D1 数据库 (DB)"]
  D1 --> FTS["search 插件更新 FTS5 全文索引"]
  D1 --> Queue["投递任务到 Cloudflare Queue (TASK_QUEUE)"]
  Queue --> Mirror["渲染静态 HTML 并写入 R2 (SITE_BUCKET)"]
  Queue --> AI["ai-summary / entries 执行异步摘要或翻译"]
  Reader["读者访问公开页面"] --> CDN["Cloudflare CDN + R2 镜像直出"]
```

---

## 一、内容与媒体（`entries`、`tags`、`media`）

### 1. 文章与独立页面（`entries`）

- **文章管理**：在 **管理后台 → 文章**（`/admin/entries`）查看、筛选、批量操作或新建文章（`/admin/entries/new`）。
- **独立页面**：在 **管理后台 → 页面**（`/admin/pages`）创建关于页、简历页等独立路由页面（访问路径为 `/<slug>`，普通文章为 `/post/<slug>`）。
- **Markdown 写作能力**：编辑器原生支持 GitHub 风格 Markdown（GFM）、代码高亮以及以下扩展语法：
  - **Callout 提示框**：支持 `[!NOTE]`、`[!TIP]`、`[!IMPORTANT]`、`[!WARNING]`、`[!CAUTION]` 五种语义卡片：
    ```markdown
    > [!TIP]
    > 这是一条提示信息，支持自定义标题与多行内容。
    ```
  - **KaTeX 数学公式**：行内公式使用 `$E = mc^2$`，块级公式使用 `$$ ... $$`。
  - **Mermaid 图表**：使用 ```` ```mermaid ```` 代码块，前端自动按需加载渲染。
- **多语言版本**：在文章编辑页顶部的语言标签栏中切换已启用的语言（如 `zh-CN`、`en`、`zh-TW`、`ja`），为同一篇文章维护多语言标题、摘要与正文。
- **统一图片裁剪与封面**：在文章设置弹窗中使用统一图片上传器，支持本地上传、输入外部图片 URL 导入以及实时比例裁剪，并自动上传至媒体库。

### 2. 标签系统（`tags`）

- 编辑文章时可直接输入或选择标签，发布后自动生成公开标签云页面（`/tags`）与单标签归档页（`/tags/<slug>`），并自动纳入站点 Sitemap。

### 3. 媒体库与存储管理（`media`）

- **媒体库（`/admin/media`）**：集中管理文章配图、站点头像/Favicon 与友链本地化头像。
- **签名直传**：配置 Cloudflare R2（绑定 `MEDIA_BUCKET`）或 S3 兼容存储后，上传图片会通过 `presign` → `PUT` → `complete` 签名直传至对象存储，不经过 Worker 转发大文件，并生成优化后的图片变体。
- **未引用媒体清理**：在 `/admin/media` 切换到 **未使用** 筛选视图，可查看引用计数为 `0` 的资源体积，点击 **清理未使用媒体** 一键释放对象存储空间与数据库记录。

---

## 二、社区互动与发现（`moments`、`comments`、`friends`、`search`）

### 1. 动态随想（`moments`）

- 在 **管理后台 → 动态**（`/admin/moments`）发布轻量短内容，适合碎碎念、状态更新或简短分享。
- 公开站点通过 `/moments` 展示时间线，支持多语言与 Markdown 渲染。

### 2. 评论系统与防刷审核（`comments`）

- **评论审核（`/admin/comments`）**：支持按全部评论或按文章维度查看、通过、拒绝或删除访客与成员评论。
- **先审后发**：在 **站点设置 → 评论** 中勾选 **需要审核**（`comments.requireApproval`），新评论将先进入待审队列。
- **Turnstile 人机验证**：在 **站点设置 → 安全验证** 中启用 Cloudflare Turnstile 并填入 `Site Key` 与 `Secret Key`，即可同时保护公开评论框与友链自助申请表单。
- **Webhook 通知**：在 **站点设置 → Webhook** 填写接收地址与签名密钥（`webhook.url` / `webhook.secret`），新评论等事件发生时会自动推送通知。

### 3. 友情链接（`friends`）

- **后台管理（`/admin/friends`）**：添加、编辑、排序或审核友链申请。
- **公开自助申请（`/friends`）**：访客可在公开友链页点击申请按钮，填写站点信息并通过头像裁剪器上传/导入头像及完成 Turnstile 验证；若在 **站点设置 → 友情链接** 开启 **自动通过**（`friends.autoAccept`），申请将直接生效。
- **Cron 定时健康检查**：若在 Cloudflare Workers 中配置了 Cron Trigger，`friends` 会定期并发探测友链站点连通性并标记不可达状态。

### 4. 全文搜索（`search`）

- 基于 D1 `FTS5` 虚拟表构建多语言全文索引，文章创建、更新、删除时自动同步索引。
- 读者可通过导航栏进入 `/search` 页面（支持 `?q=关键词` 直达）进行即时防抖检索。

---

## 三、外观、站点设置与缓存（`themes`、站点设置、`r2.cache`）

### 1. 主题切换与配置（`themes`）

- 打开 **管理后台 → 主题**（`/admin/themes`），可在已打包的主题间切换（内置 `classic` 经典主题，或通过 `RIN_PLUGINS="openRin/theme-shiue#main"` 安装的 `shiue` 主题）。
- 每个主题声明的自定义外观字段（如布局风格、导航展示等）会直接在主题页渲染为表单，保存后立即生效。

### 2. 站点基础与多语言设置（`/admin/settings`）

- **基本信息**：设置站点名称、描述、Markdown 页脚（带实时渲染预览）。
- **站点头像与静态 Favicon**：通过内置裁剪器上传站点头像（`1:1` 圆形，512px）和站点 Favicon（`1:1` 圆角 WebP，256px），也可一键复用当前管理员头像作为基底。
- **多语言与分页**：设置默认语言、启用语言列表、每页文章数（`1`–`50`），以及是否在列表页展示尚未翻译为当前语言的文章（`showUntranslatedInList`）。
- **CORS 跨域白名单**：按行或逗号配置允许访问公开接口的外部来源域名。

### 3. R2 缓存策略调优（`r2.cache`）

当绑定 `SITE_BUCKET` 并开启 [R2 写穿透镜像](../r2-mirror.md) 后，可在 **站点设置 → R2 缓存策略** 分别调整三类资源的 `Cache-Control` 响应头，界面会实时预览最终生成的 Header：

| 资源类型 | 默认策略 | 说明 |
| :--- | :--- | :--- |
| **HTML 页面**（`html`） | `no-cache` | 浏览器与 CDN 每次验证新鲜度，兼顾 R2 静态读取与发布后即时更新 |
| **订阅源与 Sitemap**（`feeds`） | `public, max-age=300, s-maxage=600` | RSS / Atom / Sitemap 允许短时边缘与浏览器缓存 |
| **静态媒体资源**（`media`） | `public, max-age=31536000, immutable` | 带指纹的前端资源与媒体文件长期强缓存 |

可选策略包括 `no-cache`、`revalidate`、`public`、`immutable`、`no-store` 与 `custom`（自定义响应头）。

---

## 四、访问统计与 AI 能力（`analytics`、`analytics-insights`、`ai-summary`）

### 1. 仪表盘概览与访问统计（`analytics`）

- 管理后台首页展示全站核心指标：**总浏览量（PV）**、**已发布 / 总文章数**、**待审评论数** 与 **待审友链数**。
- **热门文章（Top Entries）**：已发布文章可直接点击在新标签页打开公开页面，草稿或归档文章点击可直接跳转编辑页（`/entries/:id`）。
- 独立访客（UV）采用隐私友好的 **HyperLogLog** 算法估算，不依赖第三方追踪脚本。

### 2. 统计图表（`analytics-insights`）

- 打开 **管理后台 → 统计图表**（`/admin/insights`），可按时间范围查看访问量与评论数的时序堆叠图表。
- 历史数据支持通过 Cron 自动执行分层压缩（tiered compaction），控制 D1 存储增长。

### 3. AI 摘要与批量翻译（`ai-summary`、`entries`）

- **配置 AI 提供方**：在 **站点设置 → AI** 中选择使用 Cloudflare Workers AI（绑定 `AI` 变量即可，支持自定义模型名），或填写 OpenAI 兼容接口的 `API URL`、`Model` 与 `API Key`。
- **自动摘要（`ai-summary`）**：该插件默认打包但处于**关闭**状态。在 **管理后台 → 功能模块** 启用 `ai-summary` 后，可在其配置中开启 `autoSummarizeOnPublish`，发布文章时自动通过 `TASK_QUEUE` 生成摘要。
- **单篇与批量翻译**：在文章编辑页可针对缺失语言发起 AI 翻译；在 **文章列表** 勾选多篇文章执行 **批量翻译**，系统会通过 Queue 异步任务或分步调度完成多语言翻译，并实时展示进度条。

---

## 五、认证、备份迁移与自动化（`auth`、`importer`、`mcp`、`db-migrator`）

### 1. 用户、GitHub OAuth 与 API 令牌（`auth`）

- **用户管理（`/admin/users`）**：管理站点成员及角色权限（`admin`、`author`、`member`）。
- **GitHub OAuth**：在 **站点设置 → OAuth** 启用 GitHub 登录并填入 `Client ID` 与 `Client Secret`。
- **API 令牌（`/admin/tokens`）**：生成个人访问令牌（`rin_pat_*`），用于调用 REST API 或连接 MCP 客户端。详见 [API 令牌与 MCP 服务](./api-and-mcp.md)。

### 2. 数据导入与备份恢复（`importer`）

在 **管理后台 → 内容导入**（`/admin/import`）支持三种数据迁移方式：

1. **Markdown**：批量上传 `.md` / `.markdown` / `.txt` 文件或直接粘贴文本，选择目标语言后导入。
2. **WordPress XML**：上传或粘贴 WordPress 导出的 WXR `.xml` 文件。
3. **Rin 备份包（`.zip`）**：支持从旧版 Rin（v0）或当前站点导出的 `.zip` 归档恢复，可按需勾选导入文章、动态、友链与评论。

### 3. 连接 AI 客户端（`mcp`）

- 内置 Streamable HTTP MCP 服务端点位于 `/api/mcp`，使用 `Authorization: Bearer rin_pat_...` 即可让 Claude Code、Cursor、Windsurf 等 AI 工具直接读写文章、管理动态、审核评论与查询统计。

### 4. D1 数据库跨区迁移（`db-migrator`）

- `db-migrator` 为按需启用的官方内置插件（默认不打包）。当需要将 D1 从原地区迁移到更近的地区（如 `apac`）时，在构建变量 `RIN_PLUGINS` 中加入 `builtin:db-migrator` 并挂载第二个 D1 绑定（如 `DB_TARGET`），即可在 **管理后台 → 系统 → 数据库迁移**（`/admin/db-migrator`）通过 `TASK_QUEUE` 分批安全迁移表结构与全部数据。具体步骤见 [部署指南](./deploy.md)。
