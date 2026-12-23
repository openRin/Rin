import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ArrowUpRight, type IconNode, Languages, Monitor, Moon, Sun } from "lucide";
import { DASHBOARD_JS } from "./dashboard-client.ts";
import { DASHBOARD_I18N, DASHBOARD_LOCALES, getDashboardI18nScript } from "./dashboard-i18n.ts";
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

function getLatestPluginCount(history: BenchHistory): number {
  const last = history.entries[history.entries.length - 1];
  if (!last) return 14;
  return last.report.bundles.filter((b) => b.category === "plugin").length;
}

function buildLocaleMenuItems(): string {
  return DASHBOARD_LOCALES.map((loc) => {
    const msg = DASHBOARD_I18N[loc];
    const checked = loc === "en" ? "true" : "false";
    return `<button class="locale-option" type="button" role="menuitemradio" aria-checked="${checked}" data-locale="${loc}">${msg.localeName}</button>`;
  }).join("\n              ");
}

function buildIndexHtml(repo: string, pluginCount: number): string {
  const en = DASHBOARD_I18N.en;
  const pageTitle = en.pageTitle.replace("{repo}", repo);
  const pluginsLabel = en.tabs.plugins.replace("{count}", String(pluginCount));
  const poweredParts = en.footer.poweredBy.split("{brand}");
  const poweredBefore = poweredParts[0] ?? "";
  const poweredAfter = poweredParts[1] ?? "";
  return `<!doctype html>
<html lang="en" data-repo="${repo}" data-plugin-count="${pluginCount}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${pageTitle}</title>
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

        <nav class="classic-nav-pill classic-shadow" role="tablist" data-i18n-aria="tabs.navLabel" aria-label="${en.tabs.navLabel}">
          <button class="tab-btn active" type="button" data-tab="core" data-i18n="tabs.core">${en.tabs.core}</button>
          <button class="tab-btn" type="button" data-tab="plugins" data-i18n="tabs.plugins">${pluginsLabel}</button>
          <button class="tab-btn" type="button" data-tab="d1" data-i18n="tabs.d1">${en.tabs.d1}</button>
          <button class="tab-btn" type="button" data-tab="latency" data-i18n="tabs.latency">${en.tabs.latency}</button>
          <button class="tab-btn" type="button" data-tab="budget" data-i18n="tabs.budget">${en.tabs.budget}</button>
          <button class="tab-btn" type="button" data-tab="health" data-i18n="tabs.health">${en.tabs.health}</button>
        </nav>

        <div class="classic-header-right">
          <div id="locale-wrap" class="locale-wrap">
            <button
              id="locale-btn"
              class="classic-circle-btn classic-shadow locale-btn"
              type="button"
              aria-haspopup="menu"
              aria-expanded="false"
              aria-controls="locale-menu"
              data-i18n-aria="footer.language"
              data-i18n-title="footer.language"
              aria-label="${en.footer.language}"
              title="${en.footer.language}"
            >
              ${renderLucideIcon(Languages, 15)}
              <span id="locale-label">${en.localeShort}</span>
            </button>
            <div id="locale-menu" class="locale-menu classic-shadow" role="menu" data-i18n-aria="footer.language" aria-label="${en.footer.language}" hidden>
              ${buildLocaleMenuItems()}
            </div>
          </div>
          <a class="classic-circle-btn classic-shadow" href="https://github.com/${repo}" target="_blank" rel="noopener noreferrer">
            GitHub ${renderLucideIcon(ArrowUpRight, 14)}
          </a>
        </div>
      </header>

      <div class="classic-page-header classic-show">
        <div class="page-header-row">
          <div class="page-header-main">
            <h1 class="classic-page-title" data-i18n="heading">${en.heading}</h1>
            <p id="header-sub" class="classic-page-sub" data-i18n="loadingSub">${en.loadingSub}</p>
          </div>
          <div id="compare-wrap" class="mode-toggle compare-toggle" data-i18n-aria="compare.label" aria-label="${en.compare.label}" hidden>
            <button class="mode-btn active" type="button" data-compare="prev" data-i18n="compare.prev">${en.compare.prev}</button>
            <button class="mode-btn" type="button" data-compare="recent" hidden></button>
            <button class="mode-btn" type="button" data-compare="first" data-i18n="compare.first" hidden>${en.compare.first}</button>
          </div>
        </div>
      </div>

      <section id="kpi-grid" class="kpi-grid classic-show" data-i18n-aria="kpi.ariaLabel" aria-label="${en.kpi.ariaLabel}"></section>

      <section class="card classic-shadow classic-show">
        <div class="card-header">
          <div class="card-header-left">
            <h2 id="chart-title" class="card-title" data-i18n="chart.trendTitle">${en.chart.trendTitle}</h2>
            <span id="chart-hint" class="card-hint"></span>
          </div>
          <div class="chart-controls">
            <div id="y-scale-wrap" class="mode-toggle" data-i18n-aria="chart.yScaleLabel" aria-label="${en.chart.yScaleLabel}">
              <button class="mode-btn active" type="button" data-yscale="smart" data-i18n="chart.ySmart">${en.chart.ySmart}</button>
              <button class="mode-btn" type="button" data-yscale="zero" data-i18n="chart.yZero">${en.chart.yZero}</button>
            </div>
            <div id="size-mode-wrap" class="mode-toggle" data-i18n-aria="chart.sizeModeLabel" aria-label="${en.chart.sizeModeLabel}">
              <button class="mode-btn active" type="button" data-mode="gzip" data-i18n="chart.gzip">${en.chart.gzip}</button>
              <button class="mode-btn" type="button" data-mode="raw" data-i18n="chart.raw">${en.chart.raw}</button>
            </div>
          </div>
        </div>
        <div id="chart-wrap" class="chart-wrap"></div>
      </section>

      <section class="card classic-shadow classic-show">
        <div class="card-header">
          <div class="card-header-left">
            <h2 class="card-title" data-i18n="table.latestSnapshot">${en.table.latestSnapshot}</h2>
            <span id="table-hint" class="card-hint" data-i18n="table.clickHint">${en.table.clickHint}</span>
          </div>
          <div id="health-view-wrap" class="mode-toggle" data-i18n-aria="healthView.label" aria-label="${en.healthView.label}" hidden>
            <button class="mode-btn active" type="button" data-health-view="overview" data-i18n="healthView.overview">${en.healthView.overview}</button>
            <button class="mode-btn" type="button" data-health-view="hotspots" data-i18n="healthView.hotspots">${en.healthView.hotspots}</button>
            <button class="mode-btn" type="button" data-health-view="redundancy" data-i18n="healthView.redundancy">${en.healthView.redundancy}</button>
          </div>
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
        <span id="footer-powered">${poweredBefore}<a href="https://github.com/${repo}" target="_blank" rel="noopener noreferrer">Rin</a>${poweredAfter}</span>
        <span aria-hidden="true"> · </span>
        GitHub Pages
      </span>
      <fieldset class="classic-mode-switch" data-i18n-aria="footer.appearance" aria-label="${en.footer.appearance}">
        <button type="button" data-theme-mode="light" aria-pressed="false" data-i18n-aria="footer.light" data-i18n-title="footer.light" aria-label="${en.footer.light}" title="${en.footer.light}">
          ${renderLucideIcon(Sun, 15)}
        </button>
        <button type="button" data-theme-mode="auto" aria-pressed="true" data-i18n-aria="footer.system" data-i18n-title="footer.system" aria-label="${en.footer.system}" title="${en.footer.system}">
          ${renderLucideIcon(Monitor, 15)}
        </button>
        <button type="button" data-theme-mode="dark" aria-pressed="false" data-i18n-aria="footer.dark" data-i18n-title="footer.dark" aria-label="${en.footer.dark}" title="${en.footer.dark}">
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
  writeFileSync(
    join(outDir, "index.html"),
    buildIndexHtml(history.repo, getLatestPluginCount(history)),
    "utf8",
  );
  writeFileSync(join(outDir, "styles.css"), DASHBOARD_CSS.trimStart(), "utf8");
  writeFileSync(
    join(outDir, "app.js"),
    `${getDashboardI18nScript()}${DASHBOARD_JS.trimStart()}`,
    "utf8",
  );
  writeFileSync(join(outDir, "data/history.json"), `${JSON.stringify(history)}\n`, "utf8");
}
