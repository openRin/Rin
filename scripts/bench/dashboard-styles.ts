export const DASHBOARD_CSS = `
:root {
  --classic-bg: #f5f5f5;
  --classic-surface: #ffffff;
  --classic-surface-muted: #f5f5f5;
  --classic-hover: #e5e5e5;
  --classic-active: #d4d4d4;
  --classic-text: #171717;
  --classic-text-muted: #52525b;
  --classic-border-rgb: 24 24 27;
  --classic-theme: #fc466b;
  --classic-theme-rgb: 252 70 107;
  --classic-theme-hover: #b0314b;
  --danger: #dc2626;
  --danger-soft: rgb(220 38 38 / 0.1);
  --warn: #b45309;
  --warn-soft: rgb(217 119 6 / 0.12);
  --good: #059669;
  --good-soft: rgb(5 150 105 / 0.1);
  --radius-card: 1rem;
  --shadow-classic:
    0 20px 25px -5px rgb(var(--classic-border-rgb) / 0.06),
    0 8px 10px -6px rgb(var(--classic-border-rgb) / 0.06);
  --shadow-tooltip:
    0 12px 28px -4px rgb(var(--classic-border-rgb) / 0.14),
    0 4px 10px -4px rgb(var(--classic-border-rgb) / 0.08);
  --font-sans:
    system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans SC", "PingFang SC",
    "Microsoft YaHei", "Hiragino Sans GB", sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  color-scheme: light;
}

html.dark {
  --classic-bg: #1c1c1e;
  --classic-surface: #333333;
  --classic-surface-muted: #404040;
  --classic-hover: #525252;
  --classic-active: #737373;
  --classic-text: #fafafa;
  --classic-text-muted: #d4d4d8;
  --classic-border-rgb: 255 255 255;
  --danger: #f87171;
  --danger-soft: rgb(248 113 113 / 0.16);
  --warn: #fbbf24;
  --warn-soft: rgb(251 191 36 / 0.16);
  --good: #34d399;
  --good-soft: rgb(52 211 153 / 0.16);
  --shadow-tooltip: 0 14px 32px rgb(0 0 0 / 0.48);
  color-scheme: dark;
}

*, *::before, *::after { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  min-height: 100vh;
  background-color: var(--classic-bg);
  color: var(--classic-text);
  font-family: var(--font-sans);
  font-size: 14px;
  line-height: 1.5;
  overflow-x: clip;
  -webkit-font-smoothing: antialiased;
}
body { display: flex; flex-direction: column; }
a { color: var(--classic-theme); text-decoration: none; }
a:hover { color: var(--classic-theme-hover); text-decoration: underline; }
.mono { font-family: var(--font-mono); font-variant-numeric: tabular-nums; }

.classic-header-glow {
  pointer-events: none;
  position: fixed;
  inset: 0 0 auto 0;
  height: 16rem;
  z-index: 0;
  background: linear-gradient(to bottom, rgb(var(--classic-theme-rgb) / 0.15), transparent);
}
html.dark .classic-header-glow {
  background: linear-gradient(to bottom, rgb(var(--classic-theme-rgb) / 0.2), transparent);
}

@keyframes rinClassicAnvil {
  0% { transform: translateY(10px) scale(0.985); opacity: 0; }
  100% { transform: none; opacity: 1; }
}
.classic-show {
  animation: rinClassicAnvil 0.45s cubic-bezier(0.38, 0.1, 0.36, 0.9) forwards;
}
@media (prefers-reduced-motion: reduce) {
  .classic-show { animation: none; }
}

.container {
  position: relative;
  z-index: 1;
  width: 100%;
  max-width: 1080px;
  margin: 0 auto;
  padding: 1.25rem 1.25rem 3rem;
  flex: 1 1 auto;
}

.classic-topbar {
  position: relative;
  z-index: 20;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  column-gap: 1rem;
  margin-bottom: 1.5rem;
}
.classic-brand {
  justify-self: start;
  display: inline-flex;
  align-items: center;
  gap: 0.625rem;
  min-width: 0;
  color: var(--classic-text);
}
.classic-brand:hover { text-decoration: none; color: var(--classic-theme); }
.classic-brand-logo {
  width: 2rem;
  height: 2rem;
  border-radius: 0.5rem;
  object-fit: cover;
  image-rendering: pixelated;
  flex-shrink: 0;
}
.classic-brand-title {
  font-size: 1.0625rem;
  font-weight: 700;
  letter-spacing: -0.02em;
  white-space: nowrap;
}

.classic-shadow { box-shadow: var(--shadow-classic); }
.classic-nav-pill {
  justify-self: center;
  display: inline-flex;
  align-items: center;
  gap: 0.125rem;
  padding: 0.25rem 0.375rem;
  border-radius: 9999px;
  background: var(--classic-surface);
  border: 1px solid rgb(var(--classic-border-rgb) / 0.06);
  overflow-x: auto;
  scrollbar-width: none;
  max-width: 100%;
}
.classic-nav-pill::-webkit-scrollbar { display: none; }
.tab-btn {
  border: 0;
  background: transparent;
  color: var(--classic-text);
  font: inherit;
  font-size: 0.875rem;
  font-weight: 500;
  padding: 0.5rem 0.95rem;
  border-radius: 9999px;
  cursor: pointer;
  white-space: nowrap;
  transition: color 0.18s ease, background-color 0.18s ease;
}
.tab-btn:hover { color: var(--classic-theme); }
.tab-btn.active {
  color: var(--classic-theme);
  background: rgb(var(--classic-theme-rgb) / 0.1);
  font-weight: 600;
}

.classic-header-right { justify-self: end; display: inline-flex; align-items: center; gap: 0.5rem; }
.classic-circle-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.35rem;
  height: 2.375rem;
  padding: 0 0.95rem;
  border-radius: 9999px;
  border: 1px solid rgb(var(--classic-border-rgb) / 0.08);
  background: var(--classic-surface);
  color: var(--classic-text);
  font-size: 0.8125rem;
  font-weight: 500;
  white-space: nowrap;
  transition: background-color 0.15s ease, color 0.15s ease;
}
.classic-circle-btn:hover {
  background: var(--classic-hover);
  color: var(--classic-theme);
  text-decoration: none;
}

.locale-wrap { position: relative; }
.locale-btn {
  cursor: pointer;
  font-family: inherit;
  padding: 0 0.8rem;
}
.locale-menu {
  position: absolute;
  top: calc(100% + 0.5rem);
  right: 0;
  z-index: 30;
  min-width: 7.75rem;
  padding: 0.25rem;
  border-radius: 0.75rem;
  background: var(--classic-surface);
  border: 1px solid rgb(var(--classic-border-rgb) / 0.08);
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
}
.locale-menu[hidden] { display: none; }
.locale-option {
  width: 100%;
  border: 0;
  background: transparent;
  color: var(--classic-text);
  font: inherit;
  font-size: 0.8125rem;
  font-weight: 500;
  padding: 0.45rem 0.75rem;
  border-radius: 0.5rem;
  display: flex;
  align-items: center;
  cursor: pointer;
  white-space: nowrap;
  text-align: left;
  transition: background-color 0.15s ease, color 0.15s ease;
}
.locale-option:hover { background: var(--classic-surface-muted); color: var(--classic-theme); }
.locale-option[aria-checked="true"] {
  background: rgb(var(--classic-theme-rgb) / 0.1);
  color: var(--classic-theme);
  font-weight: 600;
}

.classic-page-header { margin: 0.25rem 0 1.25rem; }
.page-header-row {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 0.75rem 1rem;
  flex-wrap: wrap;
}
.page-header-main { min-width: 0; }
.classic-page-title {
  margin: 0;
  font-size: 1.5rem;
  font-weight: 700;
  letter-spacing: -0.025em;
}
.classic-page-sub {
  margin: 0.25rem 0 0;
  font-size: 0.8125rem;
  color: var(--classic-text-muted);
}

.kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 0.875rem;
  margin-bottom: 1rem;
}
.kpi-card {
  background: var(--classic-surface);
  border: 1px solid rgb(var(--classic-border-rgb) / 0.06);
  border-radius: var(--radius-card);
  padding: 1rem 1.125rem;
  min-width: 0;
}
.kpi-label {
  color: var(--classic-text-muted);
  font-size: 0.75rem;
  font-weight: 500;
  margin-bottom: 0.375rem;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.kpi-value {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  font-size: 1.375rem;
  font-weight: 700;
  letter-spacing: -0.02em;
  line-height: 1.25;
}
.kpi-meta {
  margin-top: 0.5rem;
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.75rem;
  color: var(--classic-text-muted);
}

.delta-pill {
  display: inline-flex;
  align-items: center;
  padding: 0.125rem 0.5rem;
  border-radius: 9999px;
  font-family: var(--font-mono);
  font-size: 0.6875rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  background: var(--classic-surface-muted);
  color: var(--classic-text-muted);
}
.delta-pill.up-bad { background: var(--danger-soft); color: var(--danger); }
.delta-pill.down-good { background: var(--good-soft); color: var(--good); }
.delta-pill.neutral {
  background: transparent;
  color: var(--classic-text-muted);
  cursor: help;
}
.status-pill {
  display: inline-flex;
  align-items: center;
  padding: 0.125rem 0.55rem;
  border-radius: 9999px;
  font-size: 0.6875rem;
  font-weight: 600;
  white-space: nowrap;
}
.status-pill.ok { background: var(--good-soft); color: var(--good); }
.status-pill.warn { background: var(--warn-soft); color: var(--warn); }
.status-pill.critical { background: var(--danger-soft); color: var(--danger); }
.compare-toggle[hidden], .mode-toggle[hidden] { display: none; }
.chart-controls {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
}
.file-link {
  color: var(--classic-text);
  font-size: 0.75rem;
  text-decoration: none;
  word-break: break-all;
}
.file-link:hover {
  color: var(--classic-theme);
  text-decoration: underline;
}
tbody tr.section-divider-row td {
  padding: 0.55rem 1.125rem;
  font-size: 0.72rem;
  font-weight: 650;
  color: var(--classic-text-muted);
  background: var(--classic-surface-muted);
  letter-spacing: 0.02em;
}
.metric-cell-wrap {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  min-width: 0;
}
.metric-label {
  font-size: 0.8125rem;
  font-weight: 500;
  color: var(--classic-text);
  line-height: 1.3;
}
.metric-id {
  font-family: var(--font-mono);
  font-size: 0.6875rem;
  color: var(--classic-text-muted);
  line-height: 1.2;
}
tbody tr.metric-row.selected .metric-label { color: var(--classic-theme); font-weight: 600; }
.card-title-id {
  font-family: var(--font-mono);
  font-size: 0.75rem;
  font-weight: 400;
  color: var(--classic-text-muted);
  margin-left: 0.45rem;
}

.mode-toggle {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 9999px;
  border: 1px solid rgb(var(--classic-border-rgb) / 0.1);
  background: var(--classic-surface-muted);
}
.mode-btn {
  border: 0;
  background: transparent;
  color: var(--classic-text-muted);
  font: inherit;
  font-size: 0.75rem;
  font-weight: 500;
  padding: 0.25rem 0.75rem;
  border-radius: 9999px;
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease;
}
.mode-btn.active {
  background: var(--classic-surface);
  color: var(--classic-theme);
  font-weight: 600;
  box-shadow: 0 1px 3px rgb(var(--classic-border-rgb) / 0.1);
}

.card {
  background: var(--classic-surface);
  border: 1px solid rgb(var(--classic-border-rgb) / 0.06);
  border-radius: var(--radius-card);
  margin-bottom: 1rem;
  overflow: hidden;
}
.card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.95rem 1.25rem;
  border-bottom: 1px solid rgb(var(--classic-border-rgb) / 0.07);
  flex-wrap: wrap;
}
.card-header-left { display: flex; flex-direction: column; gap: 0.125rem; min-width: 0; }
.card-title { margin: 0; font-size: 0.9375rem; font-weight: 650; }
.card-hint { font-size: 0.75rem; color: var(--classic-text-muted); }

.chart-wrap { position: relative; padding: 0.875rem 1.25rem 1.125rem; }
.chart-svg { display: block; width: 100%; height: 248px; }
.chart-tooltip {
  position: absolute;
  pointer-events: none;
  background: var(--classic-surface);
  border: 1px solid rgb(var(--classic-border-rgb) / 0.12);
  border-radius: 0.75rem;
  padding: 0.5rem 0.6875rem;
  font-size: 0.75rem;
  box-shadow: var(--shadow-tooltip);
  z-index: 10;
  min-width: 170px;
  max-width: 280px;
  opacity: 0;
  transition: opacity 80ms ease;
}
.chart-tooltip.show { opacity: 1; }
.tt-val { font-family: var(--font-mono); font-size: 0.8125rem; font-weight: 700; color: var(--classic-theme); }
.tt-meta { color: var(--classic-text-muted); margin-top: 2px; font-size: 0.6875rem; }
.tt-msg { margin-top: 4px; color: var(--classic-text); word-break: break-word; }

.table-scroll { overflow-x: auto; -webkit-overflow-scrolling: touch; }
table { width: 100%; border-collapse: collapse; font-size: 0.8125rem; }
th, td {
  padding: 0.75rem 1.125rem;
  text-align: left;
  border-bottom: 1px solid rgb(var(--classic-border-rgb) / 0.07);
  white-space: nowrap;
}
tbody tr:last-child td { border-bottom: 0; }
th { font-size: 0.75rem; font-weight: 600; color: var(--classic-text-muted); }
th.num, td.num { text-align: right; font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
tbody tr.metric-row { cursor: pointer; transition: background-color 0.15s ease; }
tbody tr.metric-row:hover { background: var(--classic-surface-muted); }
tbody tr.metric-row.selected { background: rgb(var(--classic-theme-rgb) / 0.08); }
tbody tr.metric-row.selected .metric-name { color: var(--classic-theme); font-weight: 600; }
.metric-name { font-family: var(--font-mono); font-size: 0.78125rem; font-weight: 500; }

.bar-cell { width: 160px; min-width: 100px; }
.bar-track { height: 7px; border-radius: 9999px; background: var(--classic-surface-muted); overflow: hidden; }
.bar-fill { height: 100%; border-radius: 9999px; background: linear-gradient(90deg, #fc466b, #ff7a96); }
.bar-fill.warn { background: linear-gradient(90deg, #d97706, #f59e0b); }
.bar-fill.critical { background: linear-gradient(90deg, #dc2626, #ef4444); }

.empty-state { padding: 3rem 1.25rem; text-align: center; color: var(--classic-text-muted); }

.classic-footer {
  position: relative;
  z-index: 1;
  margin-top: 1rem;
  margin-bottom: 2rem;
  padding-inline: 1rem;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.625rem;
  font-size: 0.8125rem;
  color: var(--classic-text-muted);
}
.classic-mode-switch {
  display: inline-flex;
  align-items: center;
  border-radius: 9999px;
  border: 1px solid rgb(var(--classic-border-rgb) / 0.14);
  padding: 3px;
  margin: 0;
  background: transparent;
}
.classic-mode-switch button {
  width: 2rem;
  height: 2rem;
  border: 0;
  border-radius: 9999px;
  background: transparent;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  color: var(--classic-text);
  transition: background-color 0.2s ease, box-shadow 0.2s ease, color 0.2s ease;
}
.classic-mode-switch button[aria-pressed="true"] {
  background-color: var(--classic-surface);
  color: var(--classic-theme);
  box-shadow: var(--shadow-classic);
}

@media (max-width: 860px) {
  .kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 767px) {
  .classic-topbar {
    grid-template-columns: minmax(0, 1fr) auto;
    row-gap: 0.75rem;
  }
  .classic-nav-pill {
    grid-column: 1 / -1;
    order: 3;
    justify-self: center;
    width: max-content;
    max-width: 100%;
  }
  .tab-btn { padding: 0.4375rem 0.75rem; font-size: 0.8125rem; }
}
@media (max-width: 520px) {
  .container { padding: 1rem 0.875rem 2.25rem; }
  .classic-circle-btn { height: 2.15rem; padding: 0 0.72rem; font-size: 0.75rem; }
  .locale-btn { padding: 0 0.65rem; }
  .kpi-grid { grid-template-columns: 1fr; }
  .kpi-value { font-size: 1.25rem; }
  .bar-cell { display: none; }
}
`;
