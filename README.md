<div align="center">

<img src="https://docs.openrin.org/rin-icon.png" alt="Rin" width="72" height="72" />

# Rin

**A fast, modular open-source blogging platform built on Cloudflare's free tier.**<br />
Static-site speed with a full live Admin — no server to rent, no database to babysit.

English | [简体中文](./README_zh_CN.md)

[![CI](https://github.com/openRin/Rin/actions/workflows/ci.yml/badge.svg)](https://github.com/openRin/Rin/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Docs](https://img.shields.io/badge/Docs-docs.openrin.org-fc466b)](https://docs.openrin.org/en/)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-demo.openrin.org-16a34a)](https://demo.openrin.org)

<p>
  <a href="https://docs.openrin.org/en/"><strong>Documentation</strong></a> &nbsp;·&nbsp;
  <a href="https://demo.openrin.org"><strong>Live Demo</strong></a> &nbsp;·&nbsp;
  <a href="https://docs.openrin.org/en/guide/quick-start"><strong>Quick Start (3 min)</strong></a> &nbsp;·&nbsp;
  <a href="https://github.com/openRin/rin-template"><strong>Starter Template</strong></a> &nbsp;·&nbsp;
  <a href="https://docs.openrin.org/en/guide/plugins"><strong>Plugins &amp; Themes</strong></a>
</p>

<sub>Try the live Admin at <a href="https://demo.openrin.org/admin/">demo.openrin.org/admin/</a> (<code>demo</code> / <code>demo1234</code> — resets hourly).</sub>

<br /><br />

<a href="https://docs.openrin.org/screenshots/classic-home.webp">
  <img src="https://docs.openrin.org/screenshots/classic-home-1440w.webp" alt="Rin Classic theme homepage" width="900" />
</a>

</div>

---

## Screenshots

<table>
  <tr>
    <td width="50%" align="center">
      <a href="https://docs.openrin.org/screenshots/article-reading.webp">
        <img src="https://docs.openrin.org/screenshots/article-reading-1440w.webp" alt="Article reading page with syntax highlighting, math formulas, TOC, and comment drawer" />
      </a>
      <br />
      <sub><strong>Article Reading</strong> — Shiki highlighting, KaTeX math, TOC &amp; comment drawer</sub>
    </td>
    <td width="50%" align="center">
      <a href="https://docs.openrin.org/screenshots/theme-shiue.webp">
        <img src="https://docs.openrin.org/screenshots/theme-shiue-1440w.webp" alt="Shiue waterfall theme homepage" />
      </a>
      <br />
      <sub><strong><a href="https://github.com/openRin/theme-shiue">Shiue Theme</a></strong> — Official adaptive waterfall theme</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <a href="https://docs.openrin.org/screenshots/admin-editor.webp">
        <img src="https://docs.openrin.org/screenshots/admin-editor-1440w.webp" alt="Split-pane Markdown editor with live preview" />
      </a>
      <br />
      <sub><strong>Markdown Editor</strong> — Split preview, callouts, BlurHash &amp; multilingual tabs</sub>
    </td>
    <td width="50%" align="center">
      <a href="https://docs.openrin.org/screenshots/admin-dashboard.webp">
        <img src="https://docs.openrin.org/screenshots/admin-dashboard-1440w.webp" alt="Rin Admin overview dashboard" />
      </a>
      <br />
      <sub><strong>Admin Dashboard</strong> — Traffic overview, top posts &amp; moderation queue</sub>
    </td>
  </tr>
</table>

<details>
<summary>More Admin Screenshots (Media Library, Modules &amp; Theme Appearance)</summary>

<br />

<table>
  <tr>
    <td width="33%" align="center">
      <a href="https://docs.openrin.org/screenshots/admin-media.webp">
        <img src="https://docs.openrin.org/screenshots/admin-media-1440w.webp" alt="Admin Media Library with responsive variants" />
      </a>
      <br />
      <sub><strong>Media Library</strong> — R2/S3 uploads, variants &amp; BlurHash</sub>
    </td>
    <td width="33%" align="center">
      <a href="https://docs.openrin.org/screenshots/admin-modules.webp">
        <img src="https://docs.openrin.org/screenshots/admin-modules-1440w.webp" alt="Admin Modules and dependency manager" />
      </a>
      <br />
      <sub><strong>Modules</strong> — Toggle plugins &amp; manage updates</sub>
    </td>
    <td width="33%" align="center">
      <a href="https://docs.openrin.org/screenshots/admin-appearance.webp">
        <img src="https://docs.openrin.org/screenshots/admin-appearance-1440w.webp" alt="Admin Theme Appearance settings panel" />
      </a>
      <br />
      <sub><strong>Theme Appearance</strong> — Customize colors &amp; layouts</sub>
    </td>
  </tr>
</table>

</details>

---

## Highlights

- **Zero Server Cost** — Runs natively on the **Cloudflare Workers**, **D1**, and **Queues** free tier (`max_batch_size: 1`, zero `waitUntil`). Optional R2, Workers AI, KV, Images, and Email bindings are auto-detected and preserved across deploys.
- **Static-Site Speed** — With **Static Page Cache** (`SITE_BUCKET`) enabled, public pages, archives, and feeds are served straight from R2 via Cloudflare CDN with **0 Worker requests**, while static assets and `/admin/` go through Workers Static Assets.
- **Rich Writing & Interaction** — Split Markdown editor with callouts, Shiki highlighting, KaTeX math, Mermaid diagrams, fullscreen tables, BlurHash placeholders, password-protected posts, optional revisions, nested comments, FTS5 search, Moments, Friend Links, and RSS/Atom/JSON feeds.
- **Modular Plugin & Theme Ecosystem** — Ships with **9 platform core plugins + 14 built-in blog plugins** plus **Rin Classic**, and supports build-time extensions like [Shiue Theme](https://github.com/openRin/theme-shiue), [Friend Circle](https://github.com/openRin/plugin-friend-circle), [Media Shelf](https://github.com/openRin/plugin-media-shelf), [Guestbook](https://github.com/openRin/plugin-guestbook), [Now & Uses](https://github.com/openRin/plugin-now), [Blog Cards](https://github.com/openRin/plugin-blog-cards), [Post Polls](https://github.com/openRin/plugin-polls), [Download Panels](https://github.com/openRin/plugin-downloads), [Product Showcase](https://github.com/openRin/plugin-showcase), [Shortlinks](https://github.com/openRin/plugin-shortlinks), [Reactions](https://github.com/openRin/plugin-reactions), and [Mailbox](https://github.com/openRin/plugin-mailbox).
- **Multilingual & AI Tools** — Built-in `zh-CN`, `zh-TW`, `en`, and `ja` localization with graceful fallback, plus async AI summaries and one-click batch translation via Workers AI or OpenAI-compatible APIs.
- **Agent-Ready (MCP)** — Scoped personal access tokens (`rin_pat_*`) and a built-in Streamable HTTP MCP server (`/api/mcp`) so AI assistants can draft posts, manage moments, moderate comments, and inspect stats directly.

---

## Deploy in 3 Minutes

The **only official installation method for users** is **[`openRin/rin-template`](https://github.com/openRin/rin-template)** (prefer a step-by-step generator? Use the [interactive Quick Start wizard](https://docs.openrin.org/en/guide/quick-start)):

1. Click **Use this template** on [`openRin/rin-template`](https://github.com/openRin/rin-template) to create your blog repository.
2. Add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` under **GitHub Actions → Secrets** (optionally set `RIN_VERSION` or `SITE_DOMAIN` for Static Page Cache).
3. Run the **Deploy** workflow and open `/admin/setup` to finish onboarding.

> Migrating from Rin v0.3.x (`legacy` branch)? Follow the [v0.3.x Migration Guide](https://docs.openrin.org/en/guide/migration-v0). Prefer self-hosting? Follow the [Self-Hosting & Docker Guide](https://docs.openrin.org/en/guide/self-host) using [`openRin/rin-template`](https://github.com/openRin/rin-template).

---

## Local Development (Contributors)

Cloning and building `openRin/Rin` (`main`, source-only `dev`) is strictly for contributors developing Rin core or built-in plugins:

```bash
bun install
bun run db:migrate:local
bun run dev
```

Visit `http://localhost:4321` for the public site. To run Admin locally, either build & assemble it once (`bun run build:admin && bun run assemble:embedded-admin`) and open `http://localhost:4321/admin/setup`, or run `bun run dev:admin` alongside `bun run dev`.

| Command | Description |
| :--- | :--- |
| `bun run dev` | Start unified Vite + Wrangler Worker dev server (`openrin dev`) |
| `bun run dev:admin` | Start standalone Admin SPA Vite dev server (`openrin dev --admin`) |
| `bun run plugins:sync` | Fetch & generate community plugins configured in `RIN_PLUGINS` |
| `bun run lint` | Run Biome formatting, lint, and style checks |
| `bun run check` | Typecheck all workspaces (`TypeScript 7` + `@vue/content-mapper`) |
| `bun run test` | Run unit & integration tests across packages, web, and scripts |
| `bun run build` | Sync plugins, build Admin + Web Worker, and assemble embedded `/admin/` |
| `bun run deploy` | Build and deploy unified Worker, preserve Dashboard bindings, and apply D1 migrations |

---

## Documentation

- [Documentation Home](https://docs.openrin.org/en/)
- [Core Features](https://docs.openrin.org/en/features)
- [Quick Start](https://docs.openrin.org/en/guide/quick-start) · [Deploy Guide](https://docs.openrin.org/en/guide/deploy) · [Self-Hosting & Docker](https://docs.openrin.org/en/guide/self-host) · [User Handbook](https://docs.openrin.org/en/guide/user-handbook)
- [Install & Manage Plugins](https://docs.openrin.org/en/guide/plugins) · [API & MCP](https://docs.openrin.org/en/guide/api-and-mcp)
- [Migrating from Rin v0.3.x](https://docs.openrin.org/en/guide/migration-v0)
- [Static Page Cache](https://docs.openrin.org/en/r2-mirror) · [Architecture](https://docs.openrin.org/en/architecture)
- [Contributing](./CONTRIBUTING.md) · [Security Policy](./SECURITY.md) · [License (MIT)](./LICENSE)
