export const DASHBOARD_JS = `(() => {
  const SVG_NS = "http://www.w3.org/2000/svg";
  const THEME_KEY = "rin-bench-theme";
  const state = { history: null, tab: "core", sizeMode: "gzip", selected: null };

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
    try { return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" }); }
    catch { return iso.slice(5, 10); }
  };

  function applyTheme(mode) {
    const dark = mode === "dark" || (mode === "auto" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.classList.toggle("dark", dark);
    const btn = document.getElementById("theme-toggle");
    if (btn) btn.textContent = dark ? "Light" : "Dark";
  }

  function initTheme() {
    const saved = localStorage.getItem(THEME_KEY) || "auto";
    applyTheme(saved);
    const btn = document.getElementById("theme-toggle");
    if (btn) {
      btn.addEventListener("click", () => {
        const next = document.documentElement.classList.contains("dark") ? "light" : "dark";
        localStorage.setItem(THEME_KEY, next);
        applyTheme(next);
      });
    }
  }

  function findBundle(entry, name) {
    return (entry?.report?.bundles || []).find((b) => b.name === name) || null;
  }
  function findD1(entry, name) {
    return (entry?.report?.d1 || []).find((d) => d.name === name) || null;
  }
  function findLatency(entry, name) {
    return (entry?.report?.latency || []).find((l) => l.name === name) || null;
  }

  function makeDeltaPill(curr, prev, fmtDelta, isLowerBetter = true) {
    if (prev === null || prev === undefined) return el("span", "delta-pill", "baseline");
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
      { label: "Worker Entry (Gzip)", curr: findBundle(last, "bundle/worker/entry")?.gzipBytes, prev: findBundle(prev, "bundle/worker/entry")?.gzipBytes, fmt: fmtKiB },
      { label: "Client Core JS (Gzip)", curr: findBundle(last, "bundle/client/core-js")?.gzipBytes, prev: findBundle(prev, "bundle/client/core-js")?.gzipBytes, fmt: fmtKiB },
      { label: "Admin Entry (Gzip)", curr: findBundle(last, "bundle/admin/entry")?.gzipBytes, prev: findBundle(prev, "bundle/admin/entry")?.gzipBytes, fmt: fmtKiB },
      { label: "Worker Cold Start", curr: findLatency(last, "perf/cold-start/worker-module")?.stats?.median, prev: findLatency(prev, "perf/cold-start/worker-module")?.stats?.median, fmt: fmtMs },
    ];
    for (const item of items) {
      const card = el("div", "kpi-card");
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
        if (!b) return null;
        return { entry: e, val: state.sizeMode === "raw" ? b.rawBytes : b.gzipBytes };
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
    if (state.tab === "d1") return String(val) + " rt";
    return fmtMs(val);
  }

  function renderChart(entries, metricName) {
    const titleEl = document.getElementById("chart-title");
    const hintEl = document.getElementById("chart-hint");
    const wrap = document.getElementById("chart-wrap");
    wrap.replaceChildren();
    titleEl.textContent = metricName || "Trend";
    const series = metricName ? getSeries(entries, metricName) : [];
    hintEl.textContent = series.length > 0 ? series.length + " snapshot(s) · click point to open commit" : "";
    if (series.length === 0) {
      wrap.append(el("div", "empty-state", "No history data for this metric yet."));
      return;
    }

    const W = 980, H = 240, padL = 68, padR = 20, padT = 18, padB = 34;
    const plotW = W - padL - padR, plotH = H - padT - padB;
    const allVals = series.flatMap((p) => (p.low !== undefined ? [p.low, p.val, p.high] : [p.val]));
    let minV = Math.min(...allVals), maxV = Math.max(...allVals);
    if (minV === maxV) {
      const pad = minV === 0 ? 1 : Math.abs(minV) * 0.12;
      minV = Math.max(0, minV - pad);
      maxV = maxV + pad;
    } else {
      const pad = (maxV - minV) * 0.14;
      minV = Math.max(0, minV - pad);
      maxV = maxV + pad;
    }
    const xAt = (i) => (series.length === 1 ? padL + plotW / 2 : padL + (i / (series.length - 1)) * plotW);
    const yAt = (v) => padT + (1 - (v - minV) / (maxV - minV)) * plotH;

    const svg = svgEl("svg", { viewBox: "0 0 " + W + " " + H, class: "chart-svg", role: "img", "aria-label": metricName });
    for (let g = 0; g <= 4; g += 1) {
      const y = padT + (g / 4) * plotH;
      const val = maxV - (g / 4) * (maxV - minV);
      svg.append(svgEl("line", { x1: padL, x2: W - padR, y1: y, y2: y, stroke: "var(--grid)", "stroke-width": 1 }));
      const lbl = svgEl("text", { x: padL - 8, y: y + 4, "text-anchor": "end", fill: "var(--text-muted)", "font-size": 11, "font-family": "var(--font-mono)" });
      lbl.textContent = state.tab === "d1" ? val.toFixed(1) : fmtMetricValue(val).replace(" KiB", "K").replace(" ms", "ms");
      svg.append(lbl);
    }

    if (series[0].low !== undefined && series.length > 1) {
      const top = series.map((p, i) => xAt(i).toFixed(1) + "," + yAt(p.high).toFixed(1));
      const bot = [...series].reverse().map((p, ri) => xAt(series.length - 1 - ri).toFixed(1) + "," + yAt(p.low).toFixed(1));
      svg.append(svgEl("polygon", { points: top.concat(bot).join(" "), fill: "var(--accent-soft)", stroke: "none" }));
    }

    if (series.length > 1) {
      const pts = series.map((p, i) => xAt(i).toFixed(1) + "," + yAt(p.val).toFixed(1)).join(" ");
      svg.append(svgEl("polyline", { points: pts, fill: "none", stroke: "var(--accent)", "stroke-width": 2.25, "stroke-linejoin": "round", "stroke-linecap": "round" }));
    }

    const xTicks = series.length <= 6 ? series.map((_, i) => i) : [0, Math.floor((series.length - 1) / 2), series.length - 1];
    for (const ti of xTicks) {
      const xl = svgEl("text", { x: xAt(ti), y: H - 10, "text-anchor": ti === 0 && series.length > 1 ? "start" : ti === series.length - 1 && series.length > 1 ? "end" : "middle", fill: "var(--text-muted)", "font-size": 11, "font-family": "var(--font-mono)" });
      const uniqueDates = new Set(series.map((p) => fmtShortDate(p.entry.timestamp))).size;
      xl.textContent = uniqueDates === series.length ? fmtShortDate(series[ti].entry.timestamp) : series[ti].entry.shortSha;
      svg.append(xl);
    }

    const tooltip = el("div", "chart-tooltip");
    wrap.append(svg, tooltip);
    const repo = state.history.repo || "openRin/Rin";
    series.forEach((p, i) => {
      const cx = xAt(i), cy = yAt(p.val);
      const dot = svgEl("circle", { cx, cy, r: 4.5, fill: "var(--accent)", stroke: "var(--surface)", "stroke-width": 2 });
      const hit = svgEl("circle", { cx, cy, r: 12, fill: "transparent", style: "cursor:pointer" });
      hit.addEventListener("mouseenter", () => {
        tooltip.replaceChildren();
        tooltip.append(el("div", "tt-val", fmtMetricValue(p.val) + (p.p95 !== undefined ? " (p95 " + fmtMs(p.p95) + ")" : "")));
        tooltip.append(el("div", "tt-meta mono", p.entry.shortSha + " · " + fmtShortDate(p.entry.timestamp)));
        if (p.entry.message) tooltip.append(el("div", "tt-msg", p.entry.message));
        const wrapRect = wrap.getBoundingClientRect();
        const dotRect = dot.getBoundingClientRect();
        const dx = dotRect.left + dotRect.width / 2 - wrapRect.left;
        const dy = dotRect.top - wrapRect.top;
        tooltip.style.left = Math.min(Math.max(12, dx - 95), Math.max(12, wrapRect.width - 240)) + "px";
        tooltip.style.top = Math.max(8, dy - 74) + "px";
        tooltip.classList.add("show");
        dot.setAttribute("r", "6");
      });
      hit.addEventListener("mouseleave", () => { tooltip.classList.remove("show"); dot.setAttribute("r", "4.5"); });
      hit.addEventListener("click", () => { window.open("https://github.com/" + repo + "/commit/" + p.entry.sha, "_blank", "noopener"); });
      svg.append(dot, hit);
    });
  }

  function renderTable(entries) {
    const thead = document.getElementById("metric-thead");
    const tbody = document.getElementById("metric-tbody");
    thead.replaceChildren();
    tbody.replaceChildren();
    const last = entries[entries.length - 1];
    const prev = entries.length > 1 ? entries[entries.length - 2] : null;
    const headRow = el("tr");

    let rows = [];
    if (state.tab === "core" || state.tab === "plugins") {
      const cat = state.tab === "core" ? "core" : "plugin";
      const list = (last.report.bundles || []).filter((b) => b.category === cat);
      if (cat === "plugin") list.sort((a, b) => (state.sizeMode === "raw" ? b.rawBytes - a.rawBytes : b.gzipBytes - a.gzipBytes));
      const maxVal = Math.max(1, ...list.map((b) => (state.sizeMode === "raw" ? b.rawBytes : b.gzipBytes)));
      headRow.append(el("th", "", cat === "core" ? "Bundle" : "Plugin"), el("th", "bar-cell", "Share"), el("th", "num", "Raw"), el("th", "num", "Gzip"), el("th", "num", "Delta"));
      rows = list.map((b) => ({ name: b.name, val: state.sizeMode === "raw" ? b.rawBytes : b.gzipBytes, maxVal, raw: b.rawBytes, gzip: b.gzipBytes, prevVal: findBundle(prev, b.name)?.[state.sizeMode === "raw" ? "rawBytes" : "gzipBytes"] }));
    } else if (state.tab === "d1") {
      headRow.append(el("th", "", "Route"), el("th", "num", "Roundtrips"), el("th", "num", "Δ"), el("th", "num", "SQL Queries"));
      rows = (last.report.d1 || []).map((d) => ({ name: d.name, rt: d.roundtrips, prevRt: findD1(prev, d.name)?.roundtrips, q: d.queries }));
    } else {
      headRow.append(el("th", "", "Benchmark"), el("th", "num", "Median"), el("th", "num", "Δ"), el("th", "num", "p25–p75"), el("th", "num", "p95"));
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
    if (entries.length === 0) {
      sub.textContent = "Waiting for the first benchmark snapshot on main.";
      document.getElementById("chart-wrap").replaceChildren(el("div", "empty-state", "No snapshots recorded yet."));
      return;
    }
    const last = entries[entries.length - 1];
    sub.textContent = state.history.repo + " · " + entries.length + " snapshot(s) · latest " + last.shortSha + " (" + fmtShortDate(last.timestamp) + ")";
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === state.tab));
    document.querySelectorAll(".mode-btn").forEach((b) => b.classList.toggle("active", b.dataset.mode === state.sizeMode));
    document.getElementById("size-mode-wrap").style.display = state.tab === "core" || state.tab === "plugins" ? "inline-flex" : "none";
    renderKpis(entries);
    renderTable(entries);
  }

  async function boot() {
    initTheme();
    document.querySelectorAll(".tab-btn").forEach((btn) => btn.addEventListener("click", () => { state.tab = btn.dataset.tab; state.selected = null; renderAll(); }));
    document.querySelectorAll(".mode-btn").forEach((btn) => btn.addEventListener("click", () => { state.sizeMode = btn.dataset.mode; renderAll(); }));
    const res = await fetch("./data/history.json", { cache: "no-store" });
    if (!res.ok) throw new Error("Failed to load history.json (" + res.status + ")");
    state.history = await res.json();
    renderAll();
  }

  boot().catch((err) => {
    const wrap = document.getElementById("chart-wrap");
    if (wrap) wrap.replaceChildren(el("div", "empty-state", String(err.message || err)));
  });
})();
`;
