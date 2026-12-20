<div align="center">

<img src="https://docs.openrin.org/rin-icon.png" alt="Rin" width="72" height="72" />

# Rin

**运行在 Cloudflare 免费版上的开源模块化博客平台。**<br />
静态站级的访问速度，配上完整的在线管理后台——零服务器运维，开箱即用。

[English](./README.md) | 简体中文

[![CI](https://github.com/openRin/Rin/actions/workflows/ci.yml/badge.svg)](https://github.com/openRin/Rin/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Docs](https://img.shields.io/badge/文档-docs.openrin.org-fc466b)](https://docs.openrin.org/)
[![Live Demo](https://img.shields.io/badge/在线演示-demo.openrin.org-16a34a)](https://demo.openrin.org)

<p>
  <a href="https://docs.openrin.org/"><strong>官方文档</strong></a> &nbsp;·&nbsp;
  <a href="https://demo.openrin.org"><strong>在线演示</strong></a> &nbsp;·&nbsp;
  <a href="https://docs.openrin.org/guide/quick-start"><strong>快速开始（3 分钟）</strong></a> &nbsp;·&nbsp;
  <a href="https://github.com/openRin/rin-template"><strong>官方部署模板</strong></a> &nbsp;·&nbsp;
  <a href="https://docs.openrin.org/guide/plugins"><strong>插件与主题</strong></a>
</p>

<sub>在线体验后台：<a href="https://demo.openrin.org/admin/">demo.openrin.org/admin/</a>（演示账号 <code>demo</code> / <code>demo1234</code>，每小时自动重置）。</sub>

<br /><br />

<a href="https://docs.openrin.org/screenshots/classic-home.webp">
  <img src="https://docs.openrin.org/screenshots/classic-home-1440w.webp" alt="Rin Classic 主题首页" width="900" />
</a>

</div>

---

## 界面预览

<table>
  <tr>
    <td width="50%" align="center">
      <a href="https://docs.openrin.org/screenshots/article-reading.webp">
        <img src="https://docs.openrin.org/screenshots/article-reading-1440w.webp" alt="文章阅读页：代码高亮、数学公式、目录与评论抽屉" />
      </a>
      <br />
      <sub><strong>文章阅读页</strong> — Shiki 高亮、KaTeX 公式、目录与评论抽屉</sub>
    </td>
    <td width="50%" align="center">
      <a href="https://docs.openrin.org/screenshots/theme-shiue.webp">
        <img src="https://docs.openrin.org/screenshots/theme-shiue-1440w.webp" alt="Shiue 瀑布流主题首页" />
      </a>
      <br />
      <sub><strong><a href="https://github.com/openRin/theme-shiue">Shiue 主题</a></strong> — 官方自适应瀑布流主题</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <a href="https://docs.openrin.org/screenshots/admin-editor.webp">
        <img src="https://docs.openrin.org/screenshots/admin-editor-1440w.webp" alt="分栏 Markdown 编辑器与实时预览" />
      </a>
      <br />
      <sub><strong>Markdown 编辑器</strong> — 实时分栏预览、提示框、模糊占位与多语言标签</sub>
    </td>
    <td width="50%" align="center">
      <a href="https://docs.openrin.org/screenshots/admin-dashboard.webp">
        <img src="https://docs.openrin.org/screenshots/admin-dashboard-1440w.webp" alt="Rin 管理后台概览仪表盘" />
      </a>
      <br />
      <sub><strong>管理后台概览</strong> — 访问统计、热门文章与待审队列</sub>
    </td>
  </tr>
</table>

<details>
<summary>查看更多后台截图（媒体库、功能模块与主题外观）</summary>

<br />

<table>
  <tr>
    <td width="33%" align="center">
      <a href="https://docs.openrin.org/screenshots/admin-media.webp">
        <img src="https://docs.openrin.org/screenshots/admin-media-1440w.webp" alt="管理后台媒体库与派生缩略图" />
      </a>
      <br />
      <sub><strong>媒体库</strong> — R2/S3 直传、多规格变体与 BlurHash</sub>
    </td>
    <td width="33%" align="center">
      <a href="https://docs.openrin.org/screenshots/admin-modules.webp">
        <img src="https://docs.openrin.org/screenshots/admin-modules-1440w.webp" alt="功能模块与依赖管理页面" />
      </a>
      <br />
      <sub><strong>功能模块</strong> — 一键启停插件与管理更新</sub>
    </td>
    <td width="33%" align="center">
      <a href="https://docs.openrin.org/screenshots/admin-appearance.webp">
        <img src="https://docs.openrin.org/screenshots/admin-appearance-1440w.webp" alt="管理后台主题外观设置面板" />
      </a>
      <br />
      <sub><strong>主题外观</strong> — 配色、顶栏与布局实时定制</sub>
    </td>
  </tr>
</table>

</details>

---

## 核心亮点

- **零服务器成本** — 原生运行在 **Cloudflare Workers**、**D1** 与 **Queues** 免费版（`max_batch_size: 1`，零 `waitUntil`），自动识别并保留 R2、Workers AI、KV、Images、邮件发送等控制台绑定。
- **静态站级访问速度** — 开启 **静态页面加速**（`SITE_BUCKET`）后，公开文章、归档与订阅源直接从 R2 经 Cloudflare CDN 返回，消耗 **0 次 Worker 请求**；静态资源与后台 `/admin/` 走免费无限额 Workers Static Assets。
- **完整写作与互动体验** — 分栏 Markdown 编辑器（提示框、Shiki 代码高亮、KaTeX 公式、Mermaid 图表、表格全屏查看）、模糊占位图、文章密码保护、可选历史版本回滚、嵌套评论、FTS5 全文搜索、动态随想、友情链接以及 RSS / Atom / JSON 订阅源。
- **模块化插件与主题生态** — 内置 **9 个平台核心插件 + 14 个博客功能插件** 与默认经典主题，并支持按需安装 [Shiue 主题](https://github.com/openRin/theme-shiue)、[友链朋友圈](https://github.com/openRin/plugin-friend-circle)、[书影音墙](https://github.com/openRin/plugin-media-shelf)、[留言板与弹幕墙](https://github.com/openRin/plugin-guestbook)、[近况与装备清单](https://github.com/openRin/plugin-now)、[边缘博客名片](https://github.com/openRin/plugin-blog-cards)、[文章互动投票](https://github.com/openRin/plugin-polls)、[资源下载面板](https://github.com/openRin/plugin-downloads)、[产品展示与落地页](https://github.com/openRin/plugin-showcase)、[边缘短链](https://github.com/openRin/plugin-shortlinks)、[表情互动](https://github.com/openRin/plugin-reactions) 与 [管理员邮箱](https://github.com/openRin/plugin-mailbox) 等官方扩展。
- **多语言与 AI 辅助** — 原生支持 `zh-CN`、`zh-TW`、`en`、`ja` 与优雅语言回退，内置基于 Workers AI 或兼容 OpenAI 接口的异步文章摘要与一键批量翻译。
- **Agent 就绪（MCP）** — 内置个人访问令牌（`rin_pat_*`）与标准 Streamable HTTP MCP 端点（`/api/mcp`），可直连主流 AI 助手读写文章、管理动态、审核评论与查询统计。

---

## 3 分钟快速部署

**[`openRin/rin-template`](https://github.com/openRin/rin-template)** 是面向用户的**唯一官方安装与部署方式**（推荐配合 [交互式快速开始向导](https://docs.openrin.org/guide/quick-start) 一键生成配置）：

1. 基于 [`openRin/rin-template`](https://github.com/openRin/rin-template) 创建你自己的博客仓库。
2. 在 **GitHub Actions → Secrets** 添加 `CLOUDFLARE_API_TOKEN` 与 `CLOUDFLARE_ACCOUNT_ID`（按需设置 `RIN_VERSION` 或 `SITE_DOMAIN` 开启静态页面加速）。
3. 运行 **Deploy** 工作流并访问 `/admin/setup` 完成初始化。

> 从旧版 Rin v0.3.x（`legacy` 分支）升级？请查看 [Rin v0.3.x 迁移指南](https://docs.openrin.org/guide/migration-v0)。想在自有 VPS 上自托管？请查看 [自托管与 Docker 部署](https://docs.openrin.org/guide/self-host)（基于 [`openRin/rin-template`](https://github.com/openRin/rin-template) 开箱即用）。

---

## 本地开发（贡献者）

克隆并构建 `openRin/Rin`（`main` 分支，纯源码 `dev`）仅面向参与 Rin 核心与内置插件开发的贡献者：

```bash
bun install
bun run db:migrate:local
bun run dev
```

打开 `http://localhost:4321` 预览公开站点。本地调试管理后台时，可先执行 `bun run build:admin && bun run assemble:embedded-admin` 后访问 `http://localhost:4321/admin/setup`，或配合 `bun run dev:admin` 联调。

| 命令 | 说明 |
| :--- | :--- |
| `bun run dev` | 启动 Web + API 本地开发服务器（`openrin dev`） |
| `bun run dev:admin` | 启动独立管理后台开发服务器（`openrin dev --admin`） |
| `bun run plugins:sync` | 拉取并生成 `RIN_PLUGINS` 指定的社区插件代码 |
| `bun run lint` | 运行 Biome 格式、代码规范与样式检查 |
| `bun run check` | 检查全部工作区类型（`TypeScript 7` + `@vue/content-mapper`） |
| `bun run test` | 运行全部单元与集成测试 |
| `bun run build` | 同步插件、构建管理后台与 Web Worker 并组装 `/admin/` |
| `bun run deploy` | 构建并部署一体化 Worker、保留 Dashboard 绑定并自动应用 D1 迁移 |

---

## 文档导航

- [官方文档首页](https://docs.openrin.org/)
- [核心特性](https://docs.openrin.org/features)
- [快速开始](https://docs.openrin.org/guide/quick-start) · [部署指南](https://docs.openrin.org/guide/deploy) · [自托管与 Docker 部署](https://docs.openrin.org/guide/self-host) · [用户手册](https://docs.openrin.org/guide/user-handbook)
- [安装与管理插件](https://docs.openrin.org/guide/plugins) · [API 与 MCP](https://docs.openrin.org/guide/api-and-mcp)
- [从 Rin v0.3.x 迁移](https://docs.openrin.org/guide/migration-v0)
- [静态页面加速](https://docs.openrin.org/r2-mirror) · [架构说明](https://docs.openrin.org/architecture)
- [贡献指南](./CONTRIBUTING_zh_CN.md) · [安全政策](./SECURITY.md) · [开源协议 (MIT)](./LICENSE)
