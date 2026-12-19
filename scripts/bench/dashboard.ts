import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ArrowUpRight, type IconNode, Monitor, Moon, Sun } from "lucide";
import { DASHBOARD_JS } from "./dashboard-client.ts";
import { DASHBOARD_CSS } from "./dashboard-styles.ts";
import type { BenchHistory } from "./types.ts";

function renderLucideIcon(icon: IconNode, size: number): string {
  const body = icon
    .map(([tag, attrs]) => {
      const serialized = Object.entries(attrs)
        .map(([k, v]) => `${k}="${String(v)}"`)
        .join(" ");
      return `<${tag} ${serialized} />`;
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

const HEAD_THEME_SCRIPT = `<script>(()=>{try{const p=localStorage.getItem("rin-bench-theme")||"auto";const d=p==="dark"||(p==="auto"&&matchMedia("(prefers-color-scheme:dark)").matches);document.documentElement.classList.toggle("dark",d)}catch{}})()</script>`;

function buildIndexHtml(repo: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${repo} Benchmarks</title>
    <link rel="icon" type="image/png" href="./rin-icon.png" />
    ${HEAD_THEME_SCRIPT}
    <link rel="stylesheet" href="./styles.css" />
  </head>
  <body>
    <div class="classic-header-glow" aria-hidden="true"></div>

    <main class="container">
      <header class="classic-topbar">
        <a class="classic-brand" href="https://github.com/${repo}" target="_blank" rel="noopener noreferrer">
          <img class="classic-brand-logo" src="./rin-icon.png" alt="Rin" width="32" height="32" />
          <span class="classic-brand-title">Rin</span>
        </a>

        <nav class="classic-nav-pill classic-shadow" role="tablist" aria-label="Benchmark categories">
          <button class="tab-btn active" type="button" data-tab="core">Core Bundles</button>
          <button class="tab-btn" type="button" data-tab="plugins">Plugins (14)</button>
          <button class="tab-btn" type="button" data-tab="d1">D1</button>
          <button class="tab-btn" type="button" data-tab="latency">Latency</button>
        </nav>

        <div class="classic-header-right">
          <a class="classic-circle-btn classic-shadow" href="https://github.com/${repo}" target="_blank" rel="noopener noreferrer">
            GitHub ${renderLucideIcon(ArrowUpRight, 14)}
          </a>
        </div>
      </header>

      <div class="classic-page-header classic-show">
        <h1 class="classic-page-title">Benchmarks</h1>
        <p id="header-sub" class="classic-page-sub">Loading benchmark history…</p>
      </div>

      <section id="kpi-grid" class="kpi-grid classic-show" aria-label="Key metrics"></section>

      <section class="card classic-shadow classic-show">
        <div class="card-header">
          <div class="card-header-left">
            <h2 id="chart-title" class="card-title">Trend</h2>
            <span id="chart-hint" class="card-hint"></span>
          </div>
          <div id="size-mode-wrap" class="mode-toggle" aria-label="Byte metric">
            <button class="mode-btn active" type="button" data-mode="gzip">Gzip</button>
            <button class="mode-btn" type="button" data-mode="raw">Raw</button>
          </div>
        </div>
        <div id="chart-wrap" class="chart-wrap"></div>
      </section>

      <section class="card classic-shadow classic-show">
        <div class="card-header">
          <h2 class="card-title">Latest Snapshot</h2>
          <span class="card-hint">Click any row to inspect its trend</span>
        </div>
        <div class="table-scroll">
          <table>
            <thead id="metric-thead"></thead>
            <tbody id="metric-tbody"></tbody>
          </table>
        </div>
      </section>
    </main>

    <footer class="classic-footer classic-show">
      <span>
        Powered by <a href="https://github.com/${repo}" target="_blank" rel="noopener noreferrer">Rin</a>
        <span aria-hidden="true"> · </span>
        GitHub Pages
      </span>
      <fieldset class="classic-mode-switch" aria-label="Appearance">
        <button type="button" data-theme-mode="light" aria-pressed="false" aria-label="Light mode" title="Light">
          ${renderLucideIcon(Sun, 15)}
        </button>
        <button type="button" data-theme-mode="auto" aria-pressed="true" aria-label="System theme" title="System">
          ${renderLucideIcon(Monitor, 15)}
        </button>
        <button type="button" data-theme-mode="dark" aria-pressed="false" aria-label="Dark mode" title="Dark">
          ${renderLucideIcon(Moon, 15)}
        </button>
      </fieldset>
    </footer>

    <script src="./app.js" defer></script>
  </body>
</html>
`;
}

export function buildDashboardSite(history: BenchHistory, outDir: string): void {
  mkdirSync(join(outDir, "data"), { recursive: true });
  writeFileSync(join(outDir, ".nojekyll"), "", "utf8");
  copyFileSync(join(import.meta.dir, "assets/rin-icon.png"), join(outDir, "rin-icon.png"));
  writeFileSync(join(outDir, "index.html"), buildIndexHtml(history.repo), "utf8");
  writeFileSync(join(outDir, "styles.css"), DASHBOARD_CSS.trimStart(), "utf8");
  writeFileSync(join(outDir, "app.js"), DASHBOARD_JS.trimStart(), "utf8");
  writeFileSync(join(outDir, "data/history.json"), `${JSON.stringify(history)}\n`, "utf8");
}
