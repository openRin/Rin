# 博客插件与主题目录

Rin 的博客业务能力全部以标准插件与主题包的形式实现，与社区插件共用同一套 `manifestVersion: 2` 清单、`@openrin/plugin-kernel` 依赖注入容器与 D1 独立迁移机制。

- **平台通用插件（7 个）**：`admin-console`、`auth`、`renderer-jsx`、`themes`、`notifications`、`modules`、`mcp` 由 `openRin/sdk` 提供，详见 [平台核心插件](/sdk/plugins)。
- **博客业务插件（14 个）与默认主题（1 个）**：位于 `openRin/Rin` 仓库 `plugins/*` 与 `packages/theme-classic`。
- **官方独立扩展**：如 [`openRin/plugin-oauth-oidc`](/ecosystem/plugin-oauth-oidc)、[`openRin/plugin-turnstile`](/ecosystem/plugin-turnstile)、[`openRin/plugin-db-migrator`](https://github.com/openRin/plugin-db-migrator) 等可通过 `RIN_PLUGINS` 或后台按需安装，详见 [官方扩展生态](/ecosystem/plugin-mailbox)。

> 开发者如需了解目录结构约定、`/v1/...` 路由挂载前缀、AOT 编译与插件生命周期，请阅读 [插件架构与清单](../plugins/overview.md)。

## 目录总览

### 内容与交互

| 插件 | ID | 默认启用 | 后台入口 | 可选绑定 | 说明 |
| :--- | :--- | :---: | :--- | :--- | :--- |
| [文章与页面](./entries.md) | `entries` | 是（锁定） | 文章 | `ai`、`TASK_QUEUE` | 多语言文章管理、密码保护、定时/置顶、RSS/Sitemap 与 AI 翻译 |
| [媒体库与对象存储](./media.md) | `media` | 是 | 媒体库 | `r2`、`images`、`TASK_QUEUE` | R2/S3 上传与签名直传、多规格压缩、BlurHash 占位与引用保护 |
| [标签系统](./tags.md) | `tags` | 是 | 编辑器内联 | 无 | 文章标签关联、标签云与 `/tags/:slug` 归档页 |
| [文章分类](./categories.md) | `categories` | 否 | 分类 | 无 | 多级树形分类、面包屑祖先聚合与 `/categories/:slug` 归档页 |
| [历史版本](./revisions.md) | `revisions` | 否 | 编辑器顶栏 | `TASK_QUEUE` | 自动保存修订快照、行级差异对比与无损回滚 |
| [评论系统](./comments.md) | `comments` | 是 | 评论 | `turnstile`、`rateLimiter` | 访客/成员嵌套讨论、审核、提醒邮件、倒序切换与抽屉/气泡交互 |
| [全文搜索](./search.md) | `search` | 是 | 无 | `rateLimiter`、`TASK_QUEUE` | D1 FTS5（`unicode61`）+ CJK `LIKE` 降级检索与分页搜索页 |
| [随笔动态](./moments.md) | `moments` | 是 | 动态 | `TASK_QUEUE` | 短内容动态流、多语言随记、图片附件与宽屏编辑器 |
| [友情链接](./friends.md) | `friends` | 是 | 友链 | `turnstile`、`rateLimiter`、`TASK_QUEUE` | 友链展示、自助申请、拖拽排序、头像本地化/批量压缩与健康检查 |

### 统计、AI 与运维

| 插件 | ID | 默认启用 | 后台入口 | 可选绑定 | 说明 |
| :--- | :--- | :---: | :--- | :--- | :--- |
| [基础访问统计](./analytics.md) | `analytics` | 是 | 仪表盘卡片 | `rateLimiter` | 隐私优先 PV 计数与 HyperLogLog UV 估算 |
| [高级流量洞察](./analytics-insights.md) | `analytics-insights` | 是 | 流量洞察 | `analyticsEngine` | 访问与评论时序堆叠图表及三级自动压缩 |
| [AI 摘要](./ai-summary.md) | `ai-summary` | 否 | 编辑器操作栏 | `ai`、`TASK_QUEUE` | 基于 Workers AI 或 OpenAI 兼容接口的异步文章摘要生成 |
| [数据导入与备份](./importer.md) | `importer` | 是 | 系统 → 导入导出 | `r2` | Markdown、WordPress XML 与 Rin ZIP 归档导入导出 |
| [静态页面加速](./r2-mirror.md) | `r2-mirror` | 是 | 设置 → 静态页面加速 | `SITE_BUCKET`、`TASK_QUEUE` | 公开页面 R2 预渲染与缓存响应头策略配置 |

### 内置主题

| 主题 | ID | 默认启用 | 后台入口 | 可选绑定 | 说明 |
| :--- | :--- | :---: | :--- | :--- | :--- |
| [Rin Classic 主题](./theme-classic.md) | `classic` | 是 | 设置 → 主题外观 | 无 | 悬浮/紧凑双导航栏、柔和画布、11 个完整模板与内置三态明暗切换 |

## 协作关系总览

```mermaid
flowchart TB
  subgraph Content["内容与交互"]
    ENTRIES["entries (锁定)"]
    MEDIA["media"]
    TAGS["tags"]
    CATEGORIES["categories"]
    REVISIONS["revisions"]
    SEARCH["search"]
    MOMENTS["moments"]
    COMMENTS["comments"]
    FRIENDS["friends"]
  end

  subgraph Ops["统计、AI 与运维"]
    ANALYTICS["analytics"]
    INSIGHTS["analytics-insights"]
    AISUM["ai-summary"]
    MIRROR["r2-mirror"]
  end

  TAGS -- "entry:write-batch / contributors" --> ENTRIES
  CATEGORIES -- "entry:write-batch / contributors" --> ENTRIES
  REVISIONS -- "entry:before-update 快照与回滚" --> ENTRIES
  SEARCH -- "entry:after-* 同步 FTS5" --> ENTRIES
  AISUM -- "entry:after-publish / ai-summary:generate" --> ENTRIES
  MEDIA -- "media:sync-references / ssrMedia" --> ENTRIES
  MEDIA -- "media:sync-references / ssrMedia" --> MOMENTS
  MEDIA -- "media:store-image / media:sync-references" --> FRIENDS
  MEDIA -- "media:sync-references" --> COMMENTS
  COMMENTS -- "entry:after-content / overview-batch" --> ENTRIES
  COMMENTS -- "comment:after-create" --> INSIGHTS
  ANALYTICS -- "analytics-insights-sink" --> INSIGHTS
  COMMENTS -- "analytics:overview-batch" --> ANALYTICS
  FRIENDS -- "analytics:overview-batch" --> ANALYTICS
  MIRROR -- "cache-scope / queue sync" --> ENTRIES
```
