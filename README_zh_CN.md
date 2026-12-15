# Rin Next (v1.0)

[English](./README.md) | 简体中文

**Rin Next** 是完全重构、面向 Edge 优先架构的模块化开源博客与内容发布平台，基于 **Astro 7**、**Vue 3**、**Hono**、**Drizzle ORM** 与 **Cloudflare Workers + D1** 构建。

---

## 核心特性

- **极致的 Edge 运行性能与岛屿架构（Islands）**：
  - 基于 **Astro 7 Edge SSR** 与 **Cloudflare Cache API（`caches.default`）**，通过 `cache_epoch` 自动精准失效缓存。
  - 纯阅读页面零客户端 JS；**评论（Comments）**、**搜索（Search）**、**阅读量统计（PV/UV）**、**深浅色切换**、**友链申请** 与 **代码复制 / 图片灯箱** 均以轻量级 **Vue 3 Islands** 按需激活。
  - **浏览器端重排版预渲染**：**Shiki** 语法高亮、**KaTeX** 公式与 **Mermaid** 图表均在后台浏览器撰写时预先渲染并保存渲染版本；Cloudflare Worker 端仅执行零 DOM 依赖的 HTML/SVG 严格消毒与轻量兜底，大幅压缩 Worker 体积（~315 KB gzipped）。
- **清洁无环的 Monorepo 架构**：
  - 严格分层的依赖有向无环图（DAG）：`@rin/contracts`、`@rin/i18n`、`@rin/markdown`、`@rin/db`、`@rin/ui`、`@rin/core`、`@rin/theme-sdk`、`@rin/theme-next`、`@rin/theme-classic`、`@rin/server`、`apps/admin`、`apps/web`。
  - 全栈统一采用 **Vue 3 + Tailwind CSS v4**（零 React 依赖）与严格的 **Valibot** 接口校验。
- **开放双官方主题与动态设置（`@rin/theme-sdk`）**：
  - 内置极简编辑风 **Rin Next Editorial**（默认）与经典圆角卡片风 **Rin Classic**，支持后台热切换及自动渲染主题设置表单。
- **7 个一等公民模块化功能（`FeatureManifest`）**：
  - 支持在后台实时开关并自动进行权限拦截（`403 MODULE_DISABLED`）与导航联动：
    - **评论系统**：游客/用户多级回复、人工审核开关、HMAC 签名 Webhook 通知
    - **全文检索**：基于 D1 FTS5 + 危险操作符清洗 + 单字 CJK 回退检索
    - **动态流（Moments）**：轻量化即时想法与图文记录
    - **友情链接（Friends）**：公开申请、后台审核排序与 Cron 定期健康巡检
    - **访问统计（Analytics）**：基于纯 TS HyperLogLog 的去重 UV 与 PV 统计
    - **AI 摘要**：OpenAI 兼容接口生成摘要（支持 Queue 与 `ctx.waitUntil` 降级）
    - **内容导入器（Importer）**：支持 Markdown Frontmatter、WordPress WXR XML 及 Rin v0.3.x JSON 迁移导入
- **界面与内容双层多语言（`zh-CN` / `zh-TW` / `en` / `ja`）**：
  - 默认语言无前缀路由，次要语言自动生成多语言链接、SEO `hreflang`、`/sitemap.xml` 及多语言 `/rss.xml`、`/atom.xml`、`/feed.json`。
- **零心智负担部署与前后端分离支持**：
  - 默认 **单 Worker + D1 Free Tier** 一体部署，无需配置环境变量，首次访问 `/admin/setup` 向导即可初始化。
  - 原生支持通过 `RIN_DISABLE_EMBEDDED_ADMIN=true` 禁用内置后台并将 `apps/admin` 独立部署至 Cloudflare Pages 或任意静态托管平台。

---

## 常用工作区命令

```bash
bun install                  # 安装工作区依赖
bun run dev                  # 启动 Astro + Hono Worker 本地开发服务器
bun run dev:admin            # 启动独立管理后台开发服务器

bun run test                 # 运行全部单元测试与服务端集成测试
bun run lint                 # 使用 Biome 执行代码规范与格式检查
bun run check                # 对全部 12 个工作区运行 TypeScript / vue-tsc / astro check
bun run build                # 构建管理后台与 Web Worker，并装配内置 /admin 资源
bun run build:admin:standalone # 构建前后端分离模式下的独立 Admin SPA

bun run db:generate          # 生成 Drizzle D1 SQL 迁移文件
bun run db:migrate:local     # 在本地 D1 模拟器执行迁移
bun run deploy               # 一键检查/创建 D1、执行远程迁移、构建并部署到 Cloudflare Workers
```

详细部署说明请查阅 [部署指南](./docs/guide/deploy.md) 与 [架构设计文档](./docs/architecture/rin-next.md)。
