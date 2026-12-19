import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DASHBOARD_JS } from "./dashboard-client.ts";
import { DASHBOARD_CSS } from "./dashboard-styles.ts";
import type { BenchHistory } from "./types.ts";

function buildIndexHtml(repo: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${repo} Benchmarks</title>
    <link rel="stylesheet" href="./styles.css" />
  </head>
  <body>
    <main class="container">
      <header class="topbar">
        <div class="brand-group">
          <h1 class="brand-title">Rin Benchmarks</h1>
          <p id="header-sub" class="brand-sub">Loading benchmark history…</p>
        </div>
        <div class="topbar-actions">
          <a class="btn" href="https://github.com/${repo}" target="_blank" rel="noopener noreferrer">GitHub</a>
          <button id="theme-toggle" class="btn" type="button">Dark</button>
        </div>
      </header>

      <section id="kpi-grid" class="kpi-grid" aria-label="Key metrics"></section>

      <div class="toolbar">
        <div class="tabs" role="tablist" aria-label="Benchmark categories">
          <button class="tab-btn active" type="button" data-tab="core">Core Bundles</button>
          <button class="tab-btn" type="button" data-tab="plugins">Plugins (14)</button>
          <button class="tab-btn" type="button" data-tab="d1">D1 Roundtrips</button>
          <button class="tab-btn" type="button" data-tab="latency">Runtime Latency</button>
        </div>
        <div id="size-mode-wrap" class="mode-toggle" aria-label="Byte metric">
          <button class="mode-btn active" type="button" data-mode="gzip">Gzip</button>
          <button class="mode-btn" type="button" data-mode="raw">Raw</button>
        </div>
      </div>

      <section class="card">
        <div class="card-header">
          <h2 id="chart-title" class="card-title">Trend</h2>
          <span id="chart-hint" class="card-hint"></span>
        </div>
        <div id="chart-wrap" class="chart-wrap"></div>
      </section>

      <section class="card">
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
    <script src="./app.js" defer></script>
  </body>
</html>
`;
}

export function buildDashboardSite(history: BenchHistory, outDir: string): void {
  mkdirSync(join(outDir, "data"), { recursive: true });
  writeFileSync(join(outDir, ".nojekyll"), "", "utf8");
  writeFileSync(join(outDir, "index.html"), buildIndexHtml(history.repo), "utf8");
  writeFileSync(join(outDir, "styles.css"), DASHBOARD_CSS.trimStart(), "utf8");
  writeFileSync(join(outDir, "app.js"), DASHBOARD_JS.trimStart(), "utf8");
  writeFileSync(join(outDir, "data/history.json"), `${JSON.stringify(history)}\n`, "utf8");
}
