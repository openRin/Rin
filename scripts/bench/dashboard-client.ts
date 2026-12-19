export const DASHBOARD_JS = `(() => {
  const SVG_NS = "http://www.w3.org/2000/svg";
  const THEME_KEY = "rin-bench-theme";
  const LOCALE_KEY = "rin-bench-locale";
  const state = { history: null, tab: "core", sizeMode: "gzip", selected: null, locale: "en", errorStatus: null, errorMessage: null };
  const mq = window.matchMedia("(prefers-color-scheme: dark)");

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  };
  const svgEl = (tag, attrs) => {
    const n = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) n.setAttribute(k, String(v));
    return n;
  };
  const fmtKiB = (b) => (b / 1024).toFixed(2) + " KiB";
  const fmtMs = (ns) => (ns / 1e6).toFixed(2) + " ms";
  const fmtShortDate = (iso) => {
    try { return new Date(iso).toLocaleDateString(state.locale, { month: "short", day: "numeric" }); }
    catch { return iso.slice(5, 10); }
  };

  function getRepo() {
    return state.history?.repo || document.documentElement.dataset.repo || "openRin/Rin";
  }

  function getPluginCount() {
    const entries = state.history?.entries || [];
    const last = entries[entries.length - 1];
    if (last?.report?.bundles) return last.report.bundles.filter((b) => b.category === "plugin").length;
    const raw = Number(document.documentElement.dataset.pluginCount);
    return Number.isFinite(raw) ? raw : 14;
  }

  function matchLocale(raw) {
    if (!raw) return null;
    const norm = String(raw).trim().toLowerCase().replace(/_/g, "-");
    const exact = LOCALES.find((loc) => loc.toLowerCase() === norm);
    if (exact) return exact;
    if (norm.startsWith("zh-tw") || norm.startsWith("zh-hk") || norm.startsWith("zh-mo") || norm.includes("hant")) return "zh-TW";
    if (norm.startsWith("zh")) return "zh-CN";
    if (norm.startsWith("ja")) return "ja";
    if (norm.startsWith("en")) return "en";
    return null;
  }

  function detectInitialLocale() {
    try {
      const fromQuery = matchLocale(new URLSearchParams(window.location.search).get("lang"));
      if (fromQuery) return fromQuery;
    } catch {}
    try {
      const fromStorage = matchLocale(localStorage.getItem(LOCALE_KEY));
      if (fromStorage) return fromStorage;
    } catch {}
    const langs = Array.isArray(navigator.languages) && navigator.languages.length > 0 ? navigator.languages : [navigator.language];
    for (const candidate of langs) {
      const matched = matchLocale(candidate);
      if (matched) return matched;
    }
    return "en";
  }

  function lookup(dict, key) {
    let cur = dict;
    for (const part of String(key).split(".")) {
      if (cur && typeof cur === "object" && part in cur) cur = cur[part];
      else return undefined;
    }
    return typeof cur === "string" ? cur : undefined;
  }

  function t(key, params) {
    const val = lookup(I18N[state.locale], key) ?? lookup(I18N.en, key) ?? key;
    if (!params) return val;
    return val.replace(/\\{(\\w+)\\}/g, (_, k) => (k in params ? String(params[k]) : "{" + k + "}"));
  }

  function renderPoweredBy() {
    const host = document.getElementById("footer-powered");
    if (!host) return;
    const repo = getRepo();
    const parts = t("footer.poweredBy").split("{brand}");
    const link = el("a", "", "Rin");
    link.setAttribute("href", "https://github.com/" + repo);
    link.setAttribute("target", "_blank");
    link.setAttribute("rel", "noopener noreferrer");
    host.replaceChildren(document.createTextNode(parts[0] || ""), link, document.createTextNode(parts[1] || ""));
  }

  function applyLocale(loc, persist = false) {
    const next = LOCALES.includes(loc) ? loc : "en";
    state.locale = next;
    if (persist) {
      try { localStorage.setItem(LOCALE_KEY, next); } catch {}
    }
    document.documentElement.lang = next;
    document.title = t("pageTitle", { repo: getRepo() });
    document.querySelectorAll("[data-i18n]").forEach((node) => {
      const key = node.dataset.i18n;
      if (key === "tabs.plugins") node.textContent = t(key, { count: getPluginCount() });
      else if (key === "headerSub" || key === "chart.trendTitle") return;
      else node.textContent = t(key);
    });
    document.querySelectorAll("[data-i18n-aria]").forEach((node) => {
      node.setAttribute("aria-label", t(node.dataset.i18nAria));
    });
    document.querySelectorAll("[data-i18n-title]").forEach((node) => {
      node.setAttribute("title", t(node.dataset.i18nTitle));
    });
    const label = document.getElementById("locale-label");
    if (label) label.textContent = I18N[next].localeShort;
    document.querySelectorAll("[data-locale]").forEach((btn) => {
      btn.setAttribute("aria-checked", btn.dataset.locale === next ? "true" : "false");
    });
    renderPoweredBy();
    if (state.history) {
      renderAll();
    } else if (state.errorStatus !== null || state.errorMessage) {
      const wrap = document.getElementById("chart-wrap");
      const msg = state.errorStatus !== null ? t("loadError", { status: state.errorStatus }) : state.errorMessage;
      if (wrap) wrap.replaceChildren(el("div", "empty-state", msg));
    } else {
      const sub = document.getElementById("header-sub");
      if (sub) sub.textContent = t("loadingSub");
      const title = document.getElementById("chart-title");
      if (title) title.textContent = t("chart.trendTitle");
    }
  }

  function initLocale() {
    const wrap = document.getElementById("locale-wrap");
    const btn = document.getElementById("locale-btn");
    const menu = document.getElementById("locale-menu");
    const setOpen = (open) => {
      if (!btn || !menu) return;
      btn.setAttribute("aria-expanded", open ? "true" : "false");
      menu.hidden = !open;
    };
    if (btn && menu) {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        setOpen(menu.hidden);
      });
      menu.querySelectorAll("[data-locale]").forEach((item) => {
        item.addEventListener("click", () => {
          applyLocale(item.dataset.locale, true);
          setOpen(false);
        });
      });
      document.addEventListener("click", (e) => {
        if (!menu.hidden && wrap && !wrap.contains(e.target)) setOpen(false);
      });
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && !menu.hidden) {
          setOpen(false);
          btn.focus();
        }
      });
    }
    applyLocale(detectInitialLocale(), false);
  }

  function applyTheme(mode) {
    const pref = mode === "light" || mode === "dark" || mode === "auto" ? mode : "auto";
    const dark = pref === "dark" || (pref === "auto" && mq.matches);
    document.documentElement.classList.toggle("dark", dark);
    document.querySelectorAll("[data-theme-mode]").forEach((btn) => {
      btn.setAttribute("aria-pressed", btn.dataset.themeMode === pref ? "true" : "false");
    });
  }

  function initTheme() {
    let saved = "auto";
    try { saved = localStorage.getItem(THEME_KEY) || "auto"; } catch {}
    applyTheme(saved);
    document.querySelectorAll("[data-theme-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const next = btn.dataset.themeMode || "auto";
        try { localStorage.setItem(THEME_KEY, next); } catch {}
        applyTheme(next);
      });
    });
    mq.addEventListener("change", () => {
      let cur = "auto";
      try { cur = localStorage.getItem(THEME_KEY) || "auto"; } catch {}
      if (cur === "auto") applyTheme("auto");
    });
  }

  const findBundle = (e, name) => (e?.report?.bundles || []).find((b) => b.name === name) || null;
  const findD1 = (e, name) => (e?.report?.d1 || []).find((d) => d.name === name) || null;
  const findLatency = (e, name) => (e?.report?.latency || []).find((l) => l.name === name) || null;

  function makeDeltaPill(curr, prev, fmtDelta, isLowerBetter = true) {
    if (prev === null || prev === undefined) return el("span", "delta-pill", t("kpi.baseline"));
    const d = curr - prev;
    if (Math.abs(d) < 1e-6 || fmtDelta(Math.abs(d)) === "0.00 ms") return el("span", "delta-pill", "±0");
    const pct = prev > 0 ? (d / prev) * 100 : 0;
    const sign = d > 0 ? "+" : "-";
    const cls = (isLowerBetter ? d > 0 : d < 0) ? "delta-pill up-bad" : "delta-pill down-good";
    return el("span", cls, sign + fmtDelta(Math.abs(d)) + (prev > 0 ? " (" + sign + Math.abs(pct).toFixed(1) + "%)" : ""));
  }

  function renderKpis(entries) {
    const root = document.getElementById("kpi-grid");
    root.replaceChildren();
    const last = entries[entries.length - 1];
    const prev = entries.length > 1 ? entries[entries.length - 2] : null;
    const items = [
      { label: t("kpi.workerEntry"), curr: findBundle(last, "bundle/worker/entry")?.gzipBytes, prev: findBundle(prev, "bundle/worker/entry")?.gzipBytes, fmt: fmtKiB },
      { label: t("kpi.clientCoreJs"), curr: findBundle(last, "bundle/client/core-js")?.gzipBytes, prev: findBundle(prev, "bundle/client/core-js")?.gzipBytes, fmt: fmtKiB },
      { label: t("kpi.adminEntry"), curr: findBundle(last, "bundle/admin/entry")?.gzipBytes, prev: findBundle(prev, "bundle/admin/entry")?.gzipBytes, fmt: fmtKiB },
      { label: t("kpi.workerColdStart"), curr: findLatency(last, "perf/cold-start/worker-module")?.stats?.median, prev: findLatency(prev, "perf/cold-start/worker-module")?.stats?.median, fmt: fmtMs },
    ];
    for (const item of items) {
      const card = el("div", "kpi-card classic-shadow");
      card.append(el("div", "kpi-label", item.label));
      card.append(el("div", "kpi-value", item.curr !== undefined ? item.fmt(item.curr) : "—"));
      const meta = el("div", "kpi-meta");
      if (item.curr !== undefined) meta.append(makeDeltaPill(item.curr, item.prev, item.fmt, true));
      meta.append(el("span", "mono", last.shortSha));
      card.append(meta);
      root.append(card);
    }
  }

  function getSeries(entries, metricName) {
    return entries.map((e) => {
      if (state.tab === "core" || state.tab === "plugins") {
        const b = findBundle(e, metricName);
        return b ? { entry: e, val: state.sizeMode === "raw" ? b.rawBytes : b.gzipBytes } : null;
      }
      if (state.tab === "d1") {
        const d = findD1(e, metricName);
        return d ? { entry: e, val: d.roundtrips, extra: d.queries } : null;
      }
      const l = findLatency(e, metricName);
      return l ? { entry: e, val: l.stats.median, low: l.stats.p25, high: l.stats.p75, p95: l.stats.p95 } : null;
    }).filter(Boolean);
  }

  function fmtMetricValue(val) {
    if (state.tab === "core" || state.tab === "plugins") return fmtKiB(val);
    if (state.tab === "d1") return String(val) + " " + t("table.rtUnit");
    return fmtMs(val);
  }

  function renderChart(entries, metricName) {
    const titleEl = document.getElementById("chart-title");
    const hintEl = document.getElementById("chart-hint");
    const wrap = document.getElementById("chart-wrap");
    wrap.replaceChildren();
    titleEl.textContent = metricName || t("chart.trendTitle");
    const series = metricName ? getSeries(entries, metricName) : [];
    hintEl.textContent = series.length > 0 ? t("chart.hint", { count: series.length }) : "";
    if (series.length === 0) {
      wrap.append(el("div", "empty-state", t("emptyMetric")));
      return;
    }

    const W = 980, H = 248, padL = 68, padR = 22, padT = 20, padB = 34;
    const plotW = W - padL - padR, plotH = H - padT - padB;
    const allVals = series.flatMap((p) => (p.low !== undefined ? [p.low, p.val, p.high] : [p.val]));
    let minV = Math.min(...allVals), maxV = Math.max(...allVals);
    if (minV === maxV) {
      const pad = minV === 0 ? 1 : Math.abs(minV) * 0.14;
      minV = Math.max(0, minV - pad);
      maxV += pad;
    } else {
      const pad = (maxV - minV) * 0.16;
      minV = Math.max(0, minV - pad);
      maxV += pad;
    }
    const xAt = (i) => (series.length === 1 ? padL + plotW / 2 : padL + (i / (series.length - 1)) * plotW);
    const yAt = (v) => padT + (1 - (v - minV) / (maxV - minV)) * plotH;

    const svg = svgEl("svg", { viewBox: "0 0 " + W + " " + H, class: "chart-svg", role: "img", "aria-label": metricName });
    const defs = svgEl("defs");
    const grad = svgEl("linearGradient", { id: "rin-area-grad", x1: "0", x2: "0", y1: "0", y2: "1" });
    grad.append(svgEl("stop", { offset: "0%", "stop-color": "#fc466b", "stop-opacity": "0.22" }));
    grad.append(svgEl("stop", { offset: "100%", "stop-color": "#fc466b", "stop-opacity": "0.0" }));
    defs.append(grad);
    svg.append(defs);

    for (let g = 0; g <= 4; g += 1) {
      const y = padT + (g / 4) * plotH;
      const val = maxV - (g / 4) * (maxV - minV);
      svg.append(svgEl("line", { x1: padL, x2: W - padR, y1: y, y2: y, stroke: "var(--classic-text-muted)", "stroke-opacity": "0.18", "stroke-width": 1, "stroke-dasharray": "3 4" }));
      const lbl = svgEl("text", { x: padL - 10, y: y + 4, "text-anchor": "end", fill: "var(--classic-text-muted)", "font-size": 11, "font-family": "var(--font-mono)" });
      lbl.textContent = state.tab === "d1" ? val.toFixed(1) : fmtMetricValue(val).replace(" KiB", "K").replace(" ms", "ms");
      svg.append(lbl);
    }

    if (series.length > 1) {
      if (series[0].low !== undefined) {
        const top = series.map((p, i) => xAt(i).toFixed(1) + "," + yAt(p.high).toFixed(1));
        const bot = [...series].reverse().map((p, ri) => xAt(series.length - 1 - ri).toFixed(1) + "," + yAt(p.low).toFixed(1));
        svg.append(svgEl("polygon", { points: top.concat(bot).join(" "), fill: "rgb(252 70 107 / 0.14)", stroke: "none" }));
      } else {
        const baseY = (padT + plotH).toFixed(1);
        const linePts = series.map((p, i) => xAt(i).toFixed(1) + "," + yAt(p.val).toFixed(1));
        const areaPts = [xAt(0).toFixed(1) + "," + baseY, ...linePts, xAt(series.length - 1).toFixed(1) + "," + baseY].join(" ");
        svg.append(svgEl("polygon", { points: areaPts, fill: "url(#rin-area-grad)", stroke: "none" }));
      }
      const pts = series.map((p, i) => xAt(i).toFixed(1) + "," + yAt(p.val).toFixed(1)).join(" ");
      svg.append(svgEl("polyline", { points: pts, fill: "none", stroke: "#fc466b", "stroke-width": 2.5, "stroke-linejoin": "round", "stroke-linecap": "round" }));
    }

    const xTicks = series.length <= 6 ? series.map((_, i) => i) : [0, Math.floor((series.length - 1) / 2), series.length - 1];
    const uniqueDates = new Set(series.map((p) => fmtShortDate(p.entry.timestamp))).size;
    for (const ti of xTicks) {
      const xl = svgEl("text", { x: xAt(ti), y: H - 10, "text-anchor": ti === 0 && series.length > 1 ? "start" : ti === series.length - 1 && series.length > 1 ? "end" : "middle", fill: "var(--classic-text-muted)", "font-size": 11, "font-family": "var(--font-mono)" });
      xl.textContent = uniqueDates === series.length ? fmtShortDate(series[ti].entry.timestamp) : series[ti].entry.shortSha;
      svg.append(xl);
    }

    const tooltip = el("div", "chart-tooltip");
    wrap.append(svg, tooltip);
    const repo = getRepo();
    series.forEach((p, i) => {
      const cx = xAt(i), cy = yAt(p.val);
      const halo = svgEl("circle", { cx, cy, r: 9, fill: "rgb(252 70 107 / 0.18)", opacity: "0" });
      const dot = svgEl("circle", { cx, cy, r: 4.5, fill: "#fc466b", stroke: "var(--classic-surface)", "stroke-width": 2 });
      const hit = svgEl("circle", { cx, cy, r: 14, fill: "transparent", style: "cursor:pointer" });
      hit.addEventListener("mouseenter", () => {
        tooltip.replaceChildren();
        tooltip.append(el("div", "tt-val", fmtMetricValue(p.val) + (p.p95 !== undefined ? " (" + t("chart.p95") + " " + fmtMs(p.p95) + ")" : "")));
        tooltip.append(el("div", "tt-meta mono", p.entry.shortSha + " · " + fmtShortDate(p.entry.timestamp)));
        if (p.entry.message) tooltip.append(el("div", "tt-msg", p.entry.message));
        const wrapRect = wrap.getBoundingClientRect();
        const dotRect = dot.getBoundingClientRect();
        const dx = dotRect.left + dotRect.width / 2 - wrapRect.left;
        const dy = dotRect.top - wrapRect.top;
        tooltip.style.left = Math.min(Math.max(12, dx - 95), Math.max(12, wrapRect.width - 240)) + "px";
        tooltip.style.top = Math.max(8, dy - 76) + "px";
        tooltip.classList.add("show");
        halo.setAttribute("opacity", "1");
        dot.setAttribute("r", "5.5");
      });
      hit.addEventListener("mouseleave", () => {
        tooltip.classList.remove("show");
        halo.setAttribute("opacity", "0");
        dot.setAttribute("r", "4.5");
      });
      hit.addEventListener("click", () => { window.open("https://github.com/" + repo + "/commit/" + p.entry.sha, "_blank", "noopener"); });
      svg.append(halo, dot, hit);
    });
  }

  function renderTable(entries) {
    const thead = document.getElementById("metric-thead");
    const tbody = document.getElementById("metric-tbody");
    thead.replaceChildren(); tbody.replaceChildren();
    const last = entries[entries.length - 1];
    const prev = entries.length > 1 ? entries[entries.length - 2] : null;
    const headRow = el("tr");

    let rows = [];
    if (state.tab === "core" || state.tab === "plugins") {
      const cat = state.tab === "core" ? "core" : "plugin";
      const list = (last.report.bundles || []).filter((b) => b.category === cat);
      if (cat === "plugin") list.sort((a, b) => (state.sizeMode === "raw" ? b.rawBytes - a.rawBytes : b.gzipBytes - a.gzipBytes));
      const maxVal = Math.max(1, ...list.map((b) => (state.sizeMode === "raw" ? b.rawBytes : b.gzipBytes)));
      headRow.append(el("th", "", cat === "core" ? t("table.bundle") : t("table.plugin")), el("th", "bar-cell", t("table.share")), el("th", "num", t("table.raw")), el("th", "num", t("table.gzip")), el("th", "num", t("table.delta")));
      rows = list.map((b) => ({ name: b.name, val: state.sizeMode === "raw" ? b.rawBytes : b.gzipBytes, maxVal, raw: b.rawBytes, gzip: b.gzipBytes, prevVal: findBundle(prev, b.name)?.[state.sizeMode === "raw" ? "rawBytes" : "gzipBytes"] }));
    } else if (state.tab === "d1") {
      headRow.append(el("th", "", t("table.route")), el("th", "num", t("table.roundtrips")), el("th", "num", "Δ"), el("th", "num", t("table.queries")));
      rows = (last.report.d1 || []).map((d) => ({ name: d.name, rt: d.roundtrips, prevRt: findD1(prev, d.name)?.roundtrips, q: d.queries }));
    } else {
      headRow.append(el("th", "", t("table.benchmark")), el("th", "num", t("table.median")), el("th", "num", "Δ"), el("th", "num", t("table.iqr")), el("th", "num", t("table.p95")));
      rows = (last.report.latency || []).map((l) => ({ name: l.name, s: l.stats, prevMed: findLatency(prev, l.name)?.stats?.median }));
    }
    thead.append(headRow);

    if (!rows.some((r) => r.name === state.selected)) state.selected = rows[0]?.name || null;
    for (const r of rows) {
      const tr = el("tr", "metric-row" + (r.name === state.selected ? " selected" : ""));
      tr.append(el("td", "metric-name", r.name));
      if (state.tab === "core" || state.tab === "plugins") {
        const bc = el("td", "bar-cell");
        const track = el("div", "bar-track");
        const fill = el("div", "bar-fill");
        fill.style.width = Math.max(2, (r.val / r.maxVal) * 100).toFixed(1) + "%";
        track.append(fill); bc.append(track);
        const dt = el("td", "num");
        dt.append(makeDeltaPill(r.val, r.prevVal, fmtKiB, true));
        tr.append(bc, el("td", "num", fmtKiB(r.raw)), el("td", "num", fmtKiB(r.gzip)), dt);
      } else if (state.tab === "d1") {
        const dt = el("td", "num");
        dt.append(makeDeltaPill(r.rt, r.prevRt, (n) => String(Math.round(n)), true));
        tr.append(el("td", "num", r.rt), dt, el("td", "num", r.q));
      } else {
        const dt = el("td", "num");
        dt.append(makeDeltaPill(r.s.median, r.prevMed, fmtMs, true));
        tr.append(el("td", "num", fmtMs(r.s.median)), dt, el("td", "num", fmtMs(r.s.p25) + "–" + fmtMs(r.s.p75)), el("td", "num", fmtMs(r.s.p95)));
      }
      tr.addEventListener("click", () => { state.selected = r.name; renderAll(); });
      tbody.append(tr);
    }
    renderChart(entries, state.selected);
  }

  function renderAll() {
    const entries = state.history?.entries || [];
    const sub = document.getElementById("header-sub");
    const pluginsTab = document.querySelector('[data-tab="plugins"]');
    if (pluginsTab) pluginsTab.textContent = t("tabs.plugins", { count: getPluginCount() });
    if (entries.length === 0) {
      sub.textContent = t("waitingSub");
      document.getElementById("chart-wrap").replaceChildren(el("div", "empty-state", t("emptySnapshots")));
      return;
    }
    const last = entries[entries.length - 1];
    sub.textContent = t("headerSub", { repo: getRepo(), count: entries.length, sha: last.shortSha, date: fmtShortDate(last.timestamp) });
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === state.tab));
    document.querySelectorAll(".mode-btn").forEach((b) => b.classList.toggle("active", b.dataset.mode === state.sizeMode));
    document.getElementById("size-mode-wrap").style.display = state.tab === "core" || state.tab === "plugins" ? "inline-flex" : "none";
    renderKpis(entries);
    renderTable(entries);
  }

  async function boot() {
    initTheme();
    initLocale();
    document.querySelectorAll(".tab-btn").forEach((btn) => btn.addEventListener("click", () => { state.tab = btn.dataset.tab; state.selected = null; renderAll(); }));
    document.querySelectorAll(".mode-btn").forEach((btn) => btn.addEventListener("click", () => { state.sizeMode = btn.dataset.mode; renderAll(); }));
    const res = await fetch("./data/history.json", { cache: "no-store" });
    if (!res.ok) {
      state.errorStatus = res.status;
      throw new Error(t("loadError", { status: res.status }));
    }
    state.history = await res.json();
    document.title = t("pageTitle", { repo: getRepo() });
    renderPoweredBy();
    renderAll();
  }

  boot().catch((err) => {
    state.errorMessage = String(err.message || err);
    const wrap = document.getElementById("chart-wrap");
    if (wrap) wrap.replaceChildren(el("div", "empty-state", state.errorMessage));
  });
})();
`;
