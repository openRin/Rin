import type { SupportedLocale } from "@openrin/contracts";

export interface DemoEntryTranslationSeed {
  locale: SupportedLocale;
  title: string;
  summary: string;
  contentMd: string;
}

export interface DemoEntrySeed {
  slug: string;
  type: "post" | "page";
  pinned: boolean;
  listed: boolean;
  daysAgo: number;
  pv: number;
  tags: string[];
  translations: DemoEntryTranslationSeed[];
}

export interface DemoMomentSeed {
  daysAgo: number;
  contentMd: string;
  enContentMd: string;
}

export interface DemoFriendSeed {
  name: string;
  description: string;
  avatarUrl: string;
  siteUrl: string;
  sortOrder: number;
}

export const DEMO_SITE_CONFIG = {
  siteName: "Rin Demo",
  siteDescription: "基于 Cloudflare Workers + D1 的边缘博客",
  siteAvatar: "https://docs.openrin.org/rin-icon.png",
  siteFavicon: "https://docs.openrin.org/rin-icon.png",
  siteFooterMd:
    "Rin Demo · 演示数据每小时自动重置 · 后台账号 `demo` / `demo1234` · [文档](https://docs.openrin.org)",
  activeThemeId: "classic",
  themeSettings: {
    accentColor: "#fc466b",
    headerLayout: "classic",
    headerBehavior: "fixed",
    feedLayout: "list",
    feedCardVariant: "default",
    showCoverInList: true,
    showCoverInEntry: true,
    invertSvgLogoInDark: true,
    showAdminEntry: true,
  },
  i18n: {
    defaultLocale: "zh-CN" as SupportedLocale,
    enabledLocales: ["zh-CN", "en"] as SupportedLocale[],
    showUntranslatedInList: true,
  },
};

export const DEMO_ENTRIES: readonly DemoEntrySeed[] = [
  {
    slug: "welcome-to-rin",
    type: "post",
    pinned: true,
    listed: true,
    daysAgo: 1,
    pv: 128,
    tags: ["Rin", "Cloudflare", "Demo"],
    translations: [
      {
        locale: "zh-CN",
        title: "欢迎来到 Rin 在线演示站",
        summary: "在 Cloudflare Workers 与 D1 之上体验 Rin 的前台阅读、多语言切换与后台管理。",
        contentMd: [
          "这是一个运行在 **Cloudflare Workers + D1** 上的 Rin 公开演示实例。",
          "",
          "> [!NOTE]",
          "> 为保证每位访客都能获得干净的体验，演示站的数据会**每小时自动重置**一次。",
          "",
          "## 可以体验的内容",
          "",
          "- **前台阅读**：切换浅色 / 深色 / 自动主题、浏览归档、标签、随笔、友链与全文搜索。",
          "- **多语言路由**：通过顶部语言切换查看 `zh-CN` 与 `en` 双语内容。",
          "- **管理后台**：访问 [/admin/](/admin/)，使用演示账号 `demo` / `demo1234` 登录，体验文章编辑、随笔发布、模块开关与主题配置。",
          "",
          "## 安全限制说明",
          "",
          "在演示模式下，修改密码、增删用户、创建 API 令牌以及外部密钥配置（如 S3、OAuth、Webhook）会被安全拦截；其余内容创作与主题切换均可正常试用。",
        ].join("\n"),
      },
      {
        locale: "en",
        title: "Welcome to the Rin Live Demo",
        summary:
          "Explore Rin's public reading experience, multi-locale routing, and admin console on Cloudflare Workers & D1.",
        contentMd: [
          "This is a public **Rin** demo instance running on **Cloudflare Workers + D1**.",
          "",
          "> [!NOTE]",
          "> Site data is **automatically reset every hour** so every visitor starts with a clean sandbox.",
          "",
          "## What You Can Try",
          "",
          "- **Public Site**: Switch between Light, Dark, and Auto modes, and browse Archive, Tags, Moments, Friends, and FTS5 Search.",
          "- **Multi-locale Routing**: Switch between `zh-CN` and `en` content from the header.",
          "- **Admin Console**: Open [/admin/](/admin/) and sign in with `demo` / `demo1234` to test writing posts, publishing moments, toggling modules, and customizing themes.",
          "",
          "## Demo Guardrails",
          "",
          "Account password changes, user management, API tokens, and external secret settings (S3, OAuth, Webhooks) are disabled in Demo Mode. Content editing and theme customization remain open.",
        ].join("\n"),
      },
    ],
  },
  {
    slug: "edge-architecture-workers-d1",
    type: "post",
    pinned: false,
    listed: true,
    daysAgo: 4,
    pv: 94,
    tags: ["Cloudflare", "D1", "架构"],
    translations: [
      {
        locale: "zh-CN",
        title: "零付费绑定的边缘博客架构",
        summary: "仅依赖 Cloudflare Workers 与 D1 免费额度完成 SSR 渲染、全文搜索与 PoP 缓存失效。",
        contentMd: [
          "Rin 仅将 **Worker** 与 **D1 (`DB`)** 作为必需绑定，不强制要求 KV、R2、Queues 或 Durable Objects。",
          "",
          "```ts",
          "export async function handleSsrRequest(request: Request, env: RinEnv) {",
          "  const url = new URL(request.url);",
          "  const route = await loadRoute(url, env);",
          "  return new Response(renderHtmlDocument(renderThemeRoute(url, route)), {",
          '    headers: { "Content-Type": "text/html; charset=utf-8" },',
          "  });",
          "}",
          "```",
          "",
          "| 能力 | 免费版默认方案 | 可选增强绑定 |",
          "| --- | --- | --- |",
          "| 页面缓存 | Cache API + `cache.epoch` | Cloudflare KV |",
          "| 全文搜索 | D1 SQLite FTS5 | — |",
          "| 媒体存储 | S3 兼容对象存储 | Cloudflare R2 |",
          "| 异步任务 | `ctx.waitUntil()` | Cloudflare Queues |",
        ].join("\n"),
      },
      {
        locale: "en",
        title: "Edge Blog Architecture Without Paid Bindings",
        summary:
          "How Rin runs SSR, FTS5 full-text search, and PoP cache invalidation on Cloudflare Workers + D1 free tier.",
        contentMd: [
          "Rin requires only **Cloudflare Workers** and **D1 (`DB`)**. Optional bindings such as R2, KV, Queues, and Workers AI are auto-detected when bound.",
          "",
          "```ts",
          "export async function handleSsrRequest(request: Request, env: RinEnv) {",
          "  const url = new URL(request.url);",
          "  const route = await loadRoute(url, env);",
          "  return new Response(renderHtmlDocument(renderThemeRoute(url, route)), {",
          '    headers: { "Content-Type": "text/html; charset=utf-8" },',
          "  });",
          "}",
          "```",
          "",
          "| Capability | Free Tier Default | Optional Binding |",
          "| --- | --- | --- |",
          "| Page Cache | Cache API + `cache.epoch` | Cloudflare KV |",
          "| Full-Text Search | D1 SQLite FTS5 | — |",
          "| Media Storage | S3-compatible storage | Cloudflare R2 |",
          "| Background Jobs | `ctx.waitUntil()` | Cloudflare Queues |",
        ].join("\n"),
      },
    ],
  },
  {
    slug: "markdown-typography-showcase",
    type: "post",
    pinned: false,
    listed: true,
    daysAgo: 8,
    pv: 76,
    tags: ["Markdown", "排版", "主题"],
    translations: [
      {
        locale: "zh-CN",
        title: "Markdown 排版与代码块示例",
        summary: "展示 Rin Classic 主题对标题目录、提示框、代码块与表格的默认渲染效果。",
        contentMd: [
          "Rin 内置的边缘 Markdown 引擎支持 GFM 表格、语法高亮、Callout 提示框与自动生成的文章目录。",
          "",
          "> [!TIP]",
          "> 在管理后台切换主题布局（如双栏网格或紧凑顶栏）后，所有公开页面会自动刷新缓存。",
          "",
          "## SQL 查询示例",
          "",
          "```sql",
          "SELECT e.slug, t.title, e.published_at",
          "FROM entries e",
          "JOIN entry_translations t ON t.entry_id = e.id",
          "WHERE e.status = 'published'",
          "ORDER BY e.pinned DESC, e.published_at DESC;",
          "```",
        ].join("\n"),
      },
      {
        locale: "en",
        title: "Markdown Typography & Code Highlighting",
        summary:
          "A quick look at headings, TOC generation, callouts, syntax highlighting, and tables in Rin Classic.",
        contentMd: [
          "Rin's edge Markdown pipeline supports GFM tables, syntax highlighting, callout blocks, and automatic table-of-contents extraction.",
          "",
          "> [!TIP]",
          "> Switch between list and two-column grid layouts in Admin -> Themes to preview instant cache-epoch updates.",
          "",
          "## SQL Query Example",
          "",
          "```sql",
          "SELECT e.slug, t.title, e.published_at",
          "FROM entries e",
          "JOIN entry_translations t ON t.entry_id = e.id",
          "WHERE e.status = 'published'",
          "ORDER BY e.pinned DESC, e.published_at DESC;",
          "```",
        ].join("\n"),
      },
    ],
  },
  {
    slug: "modular-features-and-mcp",
    type: "post",
    pinned: false,
    listed: true,
    daysAgo: 12,
    pv: 52,
    tags: ["插件", "MCP", "API"],
    translations: [
      {
        locale: "zh-CN",
        title: "模块化功能与内置 MCP 端点",
        summary:
          "按需开关随笔、评论、友链、全文搜索、统计分析与 AI 辅助，并通过 REST API 与 MCP 接入工具链。",
        contentMd: [
          "Rin 将评论、随笔、友链、搜索、导入导出与统计分析拆分为独立模块，可以在后台一键启停。",
          "",
          "同时提供标准 REST API (`/api/v1/*`) 与内置 MCP 端点 (`/api/mcp`)，方便配合 CLI 或 AI 客户端管理草稿与发布流程。",
        ].join("\n"),
      },
      {
        locale: "en",
        title: "Modular Features and Built-in MCP Endpoint",
        summary:
          "Toggle moments, comments, friends, search, and analytics on demand, and connect tools via REST API or MCP.",
        contentMd: [
          "Moments, comments, friends, full-text search, backup import/export, and analytics are modular features that can be toggled from the Admin console.",
          "",
          "Rin also exposes a REST API (`/api/v1/*`) and a built-in MCP endpoint (`/api/mcp`) for external tooling and AI workflows.",
        ].join("\n"),
      },
    ],
  },
  {
    slug: "about",
    type: "page",
    pinned: false,
    listed: true,
    daysAgo: 15,
    pv: 41,
    tags: [],
    translations: [
      {
        locale: "zh-CN",
        title: "关于",
        summary: "关于 Rin 开源边缘博客系统与本在线演示站。",
        contentMd: [
          "**Rin** 是一个基于 Cloudflare Workers 与 D1 的开源模块化博客系统。",
          "",
          "- 文档站：[docs.openrin.org](https://docs.openrin.org)",
          "- 源码仓库：[github.com/openRin/Rin](https://github.com/openRin/Rin)",
          "- 演示后台：[/admin/](/admin/)（账号 `demo`，密码 `demo1234`）",
        ].join("\n"),
      },
      {
        locale: "en",
        title: "About",
        summary: "About the Rin open-source edge blogging platform and this live demo.",
        contentMd: [
          "**Rin** is an open-source, modular blogging platform built on Cloudflare Workers and D1.",
          "",
          "- Documentation: [docs.openrin.org](https://docs.openrin.org)",
          "- Source Code: [github.com/openRin/Rin](https://github.com/openRin/Rin)",
          "- Demo Admin: [/admin/](/admin/) (`demo` / `demo1234`)",
        ].join("\n"),
      },
    ],
  },
];

export const DEMO_MOMENTS: readonly DemoMomentSeed[] = [
  {
    daysAgo: 1,
    contentMd: "Rin Demo 已上线，演示数据每小时整点自动回滚。欢迎体验前台阅读与 `/admin/` 后台。",
    enContentMd:
      "Rin Demo is live with automatic hourly data resets. Feel free to explore both the public site and `/admin/`.",
  },
  {
    daysAgo: 3,
    contentMd: "在 `后台 -> 主题外观` 中可以切换主题色、卡片样式与两栏瀑布流布局。",
    enContentMd:
      "You can switch accent colors, card variants, and two-column grid layout under Admin -> Themes.",
  },
  {
    daysAgo: 6,
    contentMd: "支持原生双语文章、`zh-CN` / `en` 路由前缀以及 SQLite FTS5 全文检索。",
    enContentMd:
      "Supports native bilingual entries, localized routes, and SQLite FTS5 full-text search.",
  },
];

export const DEMO_FRIENDS: readonly DemoFriendSeed[] = [
  {
    name: "Rin Docs",
    description: "Rin 官方文档与快速部署指南",
    avatarUrl: "https://docs.openrin.org/rin-icon.png",
    siteUrl: "https://docs.openrin.org",
    sortOrder: 1,
  },
  {
    name: "openRin / Rin",
    description: "GitHub 开源仓库",
    avatarUrl: "https://github.com/openRin.png",
    siteUrl: "https://github.com/openRin/Rin",
    sortOrder: 2,
  },
  {
    name: "Cloudflare Workers",
    description: "Serverless Edge Runtime",
    avatarUrl: "https://dash.cloudflare.com/favicon.ico",
    siteUrl: "https://workers.cloudflare.com",
    sortOrder: 3,
  },
];
