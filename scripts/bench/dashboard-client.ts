export const DASHBOARD_JS = `(() => {
  const SVG_NS = "http://www.w3.org/2000/svg";
  const THEME_KEY = "rin-bench-theme";
  const LOCALE_KEY = "rin-bench-locale";
  const state = { history: null, tab: "core", sizeMode: "gzip", yScale: "smart", compareMode: "prev", selected: null, locale: "en", errorStatus: null, errorMessage: null };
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
  const fmtBytesAuto = (b) => {
    if (b >= 1024 * 1024 * 1024) return (b / (1024 * 1024 * 1024)).toFixed(2) + " GiB";
    if (b >= 1024 * 1024) return (b / (1024 * 1024)).toFixed(2) + " MiB";
    if (b >= 1024) return (b / 1024).toFixed(2) + " KiB";
    return Math.round(b) + " B";
  };
  const fmtResourceVal = (v, unit) => {
    if (unit === "bytes") return fmtBytesAuto(v);
    if (unit === "ms") return v.toFixed(2) + " ms";
    return Math.round(v).toLocaleString("en-US");
  };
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
  const findBudget = (e, name) => (e?.report?.budget?.resources || []).find((r) => "budget/" + r.id === name || r.id === name) || null;

  function metricLabel(name) {
    const entry = METRICS_I18N[name];
    return entry?.[state.locale] || entry?.en || name;
  }

  function currentKind() {
    if (state.tab === "d1") return "d1";
    if (state.tab === "latency") return "latency";
    if (state.tab === "budget") return "budget";
    return "bundle";
  }

  function getBaselineInfo(entries) {
    const n = entries.length;
    if (n < 2) return { entry: null, recentOffset: 0 };
    const recentOffset = Math.min(5, n - 1);
    if (state.compareMode === "first" && n >= 3) {
      return { entry: entries[0], recentOffset };
    }
    if (state.compareMode === "recent" && n >= 4) {
      return { entry: entries[n - 1 - recentOffset], recentOffset };
    }
    return { entry: entries[n - 2], recentOffset };
  }

  function niceStep(rawStep) {
    if (!Number.isFinite(rawStep) || rawStep <= 0) return 1;
    const pow = 10 ** Math.floor(Math.log10(rawStep));
    const norm = rawStep / pow;
    let nice = 10;
    if (norm <= 1) nice = 1;
    else if (norm <= 2) nice = 2;
    else if (norm <= 2.5) nice = 2.5;
    else if (norm <= 5) nice = 5;
    return nice * pow;
  }

  function computeYAxisRange(values, kind, yMode) {
    const n = SCALE_CFG.intervals;
    if (!values.length) return { min: 0, max: n, step: 1, ticks: [0, 1, 2, 3, 4], truncated: false };
    const dataMin = Math.min(...values);
    const dataMax = Math.max(...values);
    if (kind === "d1") {
      const targetMax = Math.max(n, Math.ceil(dataMax + 1));
      const step = Math.max(1, Math.ceil(targetMax / n));
      return { min: 0, max: step * n, step, ticks: Array.from({ length: n + 1 }, (_, i) => i * step), truncated: false };
    }
    if (kind === "budget") {
      const rawMax = dataMax > 0 ? dataMax * 1.15 : 10;
      const rawMin = yMode === "smart" && dataMin > 0 && dataMax - dataMin < dataMax * 0.4 ? Math.max(0, dataMin - (dataMax - dataMin) * 0.5) : 0;
      let step = niceStep((rawMax - rawMin) / n);
      let minV = yMode === "zero" || rawMin <= rawMax * SCALE_CFG.snapZeroRatio ? 0 : Math.max(0, Math.floor(rawMin / step) * step);
      let maxV = minV + step * n;
      while (maxV < dataMax) {
        step = niceStep(step * 1.25);
        maxV = minV + step * n;
      }
      return { min: minV, max: maxV, step, ticks: Array.from({ length: n + 1 }, (_, i) => minV + i * step), truncated: minV > 0 };
    }
    const unitScale = kind === "bundle" ? 1024 : 1e6;
    const uMin = dataMin / unitScale;
    const uMax = dataMax / unitScale;
    const minSpan = kind === "bundle"
      ? Math.max(uMax * SCALE_CFG.bundleMinSpanRatio, SCALE_CFG.bundleMinSpanBytes / unitScale)
      : Math.max(uMax * SCALE_CFG.latencyMinSpanRatio, SCALE_CFG.latencyMinSpanNs / unitScale);
    let rawMin = 0;
    let rawMax = uMax > 0 ? uMax * 1.12 : 1;
    if (yMode === "smart" && uMax > 0) {
      const dataSpan = Math.max(0, uMax - uMin);
      const targetSpan = Math.max(dataSpan * 1.32, minSpan);
      const mid = (uMin + uMax) / 2;
      rawMin = Math.max(0, mid - targetSpan / 2);
      rawMax = Math.max(uMax, mid + targetSpan / 2);
      if (rawMin <= rawMax * SCALE_CFG.snapZeroRatio) rawMin = 0;
    }
    let stepU = niceStep((rawMax - rawMin) / n);
    let minU = Math.max(0, Math.floor(rawMin / stepU) * stepU);
    if (yMode === "zero" || minU <= rawMax * SCALE_CFG.snapZeroRatio) minU = 0;
    let maxU = minU + stepU * n;
    while (maxU < uMax) {
      stepU = niceStep(stepU * 1.25);
      minU = yMode === "zero" ? 0 : Math.max(0, Math.floor(rawMin / stepU) * stepU);
      if (minU <= rawMax * SCALE_CFG.snapZeroRatio) minU = 0;
      maxU = minU + stepU * n;
    }
    return {
      min: minU * unitScale,
      max: maxU * unitScale,
      step: stepU * unitScale,
      ticks: Array.from({ length: n + 1 }, (_, i) => (minU + i * stepU) * unitScale),
      truncated: minU > 0,
    };
  }

  function classifyDelta(curr, prev, kind) {
    if (prev === null || prev === undefined) return { status: "baseline", delta: 0, pct: null };
    const delta = curr - prev;
    const pct = prev > 0 ? (delta / prev) * 100 : null;
    const absDelta = Math.abs(delta);
    const absPct = pct !== null ? Math.abs(pct) : Number.POSITIVE_INFINITY;
    const unchanged = kind === "d1"
      ? delta === 0
      : kind === "budget"
        ? (absDelta < 0.01 || (absPct < 1))
        : kind === "bundle"
          ? absDelta < SCALE_CFG.bundleDeadbandAbs || (absDelta < SCALE_CFG.bundleDeadbandSoftAbs && absPct < SCALE_CFG.bundleDeadbandSoftPct)
          : absDelta < SCALE_CFG.latencyDeadbandAbsNs || absPct < SCALE_CFG.latencyDeadbandPct;
    if (unchanged) return { status: "unchanged", delta, pct };
    return { status: delta > 0 ? "up" : "down", delta, pct };
  }

  function makeDeltaPill(curr, prev, fmtDelta, kind, baselineSha) {
    const res = classifyDelta(curr, prev, kind);
    if (res.status === "baseline") return el("span", "delta-pill", t("kpi.baseline"));
    const sign = res.delta > 0 ? "+" : res.delta < 0 ? "-" : "±";
    const rawText = sign + fmtDelta(Math.abs(res.delta)) + (res.pct !== null ? " (" + sign + Math.abs(res.pct).toFixed(1) + "%)" : "");
    const vsNote = baselineSha ? " · " + t("compare.vsSha", { sha: baselineSha }) : "";
    if (res.status === "unchanged") {
      const node = el("span", "delta-pill neutral", "—");
      node.setAttribute("title", t("compare.unchanged", { raw: rawText }) + vsNote);
      return node;
    }
    const cls = res.status === "up" ? "delta-pill up-bad" : "delta-pill down-good";
    const node = el("span", cls, rawText);
    if (baselineSha) node.setAttribute("title", t("compare.vsSha", { sha: baselineSha }));
    return node;
  }

  function renderKpis(entries, baseline) {
    const root = document.getElementById("kpi-grid");
    root.replaceChildren();
    const last = entries[entries.length - 1];
    const items = [
      { label: t("kpi.workerEntry"), curr: findBundle(last, "bundle/worker/entry")?.gzipBytes, prev: findBundle(baseline, "bundle/worker/entry")?.gzipBytes, fmt: fmtKiB, kind: "bundle" },
      { label: t("kpi.clientCoreJs"), curr: findBundle(last, "bundle/client/core-js")?.gzipBytes, prev: findBundle(baseline, "bundle/client/core-js")?.gzipBytes, fmt: fmtKiB, kind: "bundle" },
      { label: t("kpi.adminEntry"), curr: findBundle(last, "bundle/admin/entry")?.gzipBytes, prev: findBundle(baseline, "bundle/admin/entry")?.gzipBytes, fmt: fmtKiB, kind: "bundle" },
      { label: t("kpi.workerColdStart"), curr: findLatency(last, "perf/cold-start/worker-module")?.stats?.median, prev: findLatency(baseline, "perf/cold-start/worker-module")?.stats?.median, fmt: fmtMs, kind: "latency" },
    ];
    for (const item of items) {
      const card = el("div", "kpi-card classic-shadow");
      card.append(el("div", "kpi-label", item.label));
      card.append(el("div", "kpi-value", item.curr !== undefined ? item.fmt(item.curr) : "—"));
      const meta = el("div", "kpi-meta");
      if (item.curr !== undefined) meta.append(makeDeltaPill(item.curr, item.prev, item.fmt, item.kind, baseline?.shortSha));
      meta.append(el("span", "mono", baseline ? t("compare.vsSha", { sha: baseline.shortSha }) : last.shortSha));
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
      if (state.tab === "budget") {
        const r = findBudget(e, metricName);
        return r ? { entry: e, val: r.dailyUsage, unit: r.unit, limit: r.dailyLimit } : null;
      }
      const l = findLatency(e, metricName);
      return l ? { entry: e, val: l.stats.median, low: l.stats.p25, high: l.stats.p75, p95: l.stats.p95 } : null;
    }).filter(Boolean);
  }

  function fmtMetricValue(val, unit) {
    if (state.tab === "core" || state.tab === "plugins") return fmtKiB(val);
    if (state.tab === "d1") return String(val) + " " + t("table.rtUnit");
    if (state.tab === "budget") return fmtResourceVal(val, unit || "rows");
    return fmtMs(val);
  }

  function renderChart(entries, metricName) {
    const titleEl = document.getElementById("chart-title");
    const hintEl = document.getElementById("chart-hint");
    const wrap = document.getElementById("chart-wrap");
    wrap.replaceChildren();
    if (metricName) {
      const label = metricLabel(metricName);
      if (label !== metricName) titleEl.replaceChildren(document.createTextNode(label), el("span", "card-title-id", metricName));
      else titleEl.textContent = metricName;
    } else {
      titleEl.textContent = t("chart.trendTitle");
    }
    const series = metricName ? getSeries(entries, metricName) : [];
    const kind = currentKind();
    if (series.length === 0) {
      hintEl.textContent = "";
      wrap.append(el("div", "empty-state", t(state.tab === "budget" ? "emptyBudget" : "emptyMetric")));
      return;
    }

    const W = 980, H = 248, padL = 72, padR = 22, padT = 20, padB = 34;
    const plotW = W - padL - padR, plotH = H - padT - padB;
    const allVals = series.flatMap((p) => (p.low !== undefined ? [p.low, p.val, p.high] : [p.val]));
    const range = computeYAxisRange(allVals, kind, state.yScale);
    const minV = range.min;
    const maxV = range.max;
    const unit = series[0]?.unit;
    const fmtTick = (val) => {
      if (kind === "d1") return String(Math.round(val));
      if (kind === "budget") return fmtResourceVal(val, unit || "rows");
      if (kind === "bundle") {
        const k = val / 1024;
        return (k >= 100 ? k.toFixed(0) : k >= 10 ? k.toFixed(1).replace(/\\.0$/, "") : k.toFixed(2).replace(/\\.?0+$/, "")) + " KiB";
      }
      const ms = val / 1e6;
      return (ms >= 10 ? ms.toFixed(1).replace(/\\.0$/, "") : ms.toFixed(2).replace(/\\.?0+$/, "")) + " ms";
    };
    const baseHint = t("chart.hint", { count: series.length });
    hintEl.textContent = range.truncated ? baseHint + " · " + t("chart.yTruncatedNote", { min: fmtTick(minV) }) : baseHint;

    const xAt = (i) => (series.length === 1 ? padL + plotW / 2 : padL + (i / (series.length - 1)) * plotW);
    const yAt = (v) => padT + (1 - (v - minV) / (maxV - minV)) * plotH;

    const svg = svgEl("svg", { viewBox: "0 0 " + W + " " + H, class: "chart-svg", role: "img", "aria-label": metricLabel(metricName) });
    const defs = svgEl("defs");
    const grad = svgEl("linearGradient", { id: "rin-area-grad", x1: "0", x2: "0", y1: "0", y2: "1" });
    grad.append(svgEl("stop", { offset: "0%", "stop-color": "#fc466b", "stop-opacity": "0.22" }));
    grad.append(svgEl("stop", { offset: "100%", "stop-color": "#fc466b", "stop-opacity": "0.0" }));
    defs.append(grad);
    svg.append(defs);

    for (const val of range.ticks) {
      const y = yAt(val);
      svg.append(svgEl("line", { x1: padL, x2: W - padR, y1: y, y2: y, stroke: "var(--classic-text-muted)", "stroke-opacity": "0.18", "stroke-width": 1, "stroke-dasharray": "3 4" }));
      const lbl = svgEl("text", { x: padL - 10, y: y + 4, "text-anchor": "end", fill: "var(--classic-text-muted)", "font-size": 11, "font-family": "var(--font-mono)" });
      lbl.textContent = fmtTick(val);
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
        tooltip.append(el("div", "tt-val", fmtMetricValue(p.val, p.unit) + (p.p95 !== undefined ? " (" + t("chart.p95") + " " + fmtMs(p.p95) + ")" : "")));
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

  function renderTable(entries, baseline) {
    const thead = document.getElementById("metric-thead");
    const tbody = document.getElementById("metric-tbody");
    thead.replaceChildren(); tbody.replaceChildren();
    const last = entries[entries.length - 1];
    const headRow = el("tr");

    let rows = [];
    if (state.tab === "core" || state.tab === "plugins") {
      const cat = state.tab === "core" ? "core" : "plugin";
      const list = (last.report.bundles || []).filter((b) => b.category === cat);
      if (cat === "plugin") list.sort((a, b) => (state.sizeMode === "raw" ? b.rawBytes - a.rawBytes : b.gzipBytes - a.gzipBytes));
      const maxVal = Math.max(1, ...list.map((b) => (state.sizeMode === "raw" ? b.rawBytes : b.gzipBytes)));
      headRow.append(el("th", "", cat === "core" ? t("table.bundle") : t("table.plugin")), el("th", "bar-cell", t("table.share")), el("th", "num", t("table.raw")), el("th", "num", t("table.gzip")), el("th", "num", t("table.delta")));
      rows = list.map((b) => ({ name: b.name, val: state.sizeMode === "raw" ? b.rawBytes : b.gzipBytes, maxVal, raw: b.rawBytes, gzip: b.gzipBytes, prevVal: findBundle(baseline, b.name)?.[state.sizeMode === "raw" ? "rawBytes" : "gzipBytes"] }));
    } else if (state.tab === "d1") {
      headRow.append(el("th", "", t("table.route")), el("th", "num", t("table.roundtrips")), el("th", "num", "Δ"), el("th", "num", t("table.queries")));
      rows = (last.report.d1 || []).map((d) => ({ name: d.name, rt: d.roundtrips, prevRt: findD1(baseline, d.name)?.roundtrips, q: d.queries }));
    } else if (state.tab === "budget") {
      headRow.append(
        el("th", "", t("table.resource")),
        el("th", "bar-cell", t("table.usagePct")),
        el("th", "num", t("table.dailyUsage")),
        el("th", "num", t("table.limit")),
        el("th", "num", t("table.delta")),
        el("th", "num", t("table.status")),
      );
      rows = (last.report.budget?.resources || []).map((r) => ({
        name: "budget/" + r.id,
        dailyUsage: r.dailyUsage,
        dailyLimit: r.dailyLimit,
        unit: r.unit,
        usagePct: r.usagePct,
        status: r.status,
        note: r.note,
        prevUsage: findBudget(baseline, r.id)?.dailyUsage,
      }));
    } else {
      headRow.append(el("th", "", t("table.benchmark")), el("th", "num", t("table.median")), el("th", "num", "Δ"), el("th", "num", t("table.iqr")), el("th", "num", t("table.p95")));
      rows = (last.report.latency || []).map((l) => ({ name: l.name, s: l.stats, prevMed: findLatency(baseline, l.name)?.stats?.median }));
    }
    thead.append(headRow);

    if (state.tab === "budget" && rows.length === 0) {
      const emptyTr = el("tr");
      const emptyTd = el("td", "empty-state", t("emptyBudget"));
      emptyTd.setAttribute("colspan", "6");
      emptyTr.append(emptyTd);
      tbody.append(emptyTr);
      state.selected = null;
      renderChart(entries, null);
      return;
    }

    if (!rows.some((r) => r.name === state.selected)) state.selected = rows[0]?.name || null;
    for (const r of rows) {
      const tr = el("tr", "metric-row" + (r.name === state.selected ? " selected" : ""));
      const nameCell = el("td", "metric-name");
      const wrap = el("div", "metric-cell-wrap");
      const human = metricLabel(r.name);
      wrap.append(el("span", "metric-label", human));
      if (human !== r.name) wrap.append(el("span", "metric-id", r.name));
      nameCell.append(wrap);
      tr.append(nameCell);
      if (state.tab === "core" || state.tab === "plugins") {
        const bc = el("td", "bar-cell");
        const track = el("div", "bar-track");
        const fill = el("div", "bar-fill");
        fill.style.width = Math.max(2, (r.val / r.maxVal) * 100).toFixed(1) + "%";
        track.append(fill); bc.append(track);
        const dt = el("td", "num");
        dt.append(makeDeltaPill(r.val, r.prevVal, fmtKiB, "bundle", baseline?.shortSha));
        tr.append(bc, el("td", "num", fmtKiB(r.raw)), el("td", "num", fmtKiB(r.gzip)), dt);
      } else if (state.tab === "d1") {
        const dt = el("td", "num");
        dt.append(makeDeltaPill(r.rt, r.prevRt, (n) => String(Math.round(n)), "d1", baseline?.shortSha));
        tr.append(el("td", "num", r.rt), dt, el("td", "num", r.q));
      } else if (state.tab === "budget") {
        const bc = el("td", "bar-cell");
        const track = el("div", "bar-track");
        const fill = el("div", "bar-fill" + (r.status === "critical" ? " critical" : r.status === "warn" ? " warn" : ""));
        fill.style.width = Math.min(100, Math.max(r.usagePct > 0 ? 2 : 0, r.usagePct)).toFixed(1) + "%";
        track.append(fill);
        bc.append(track);
        const dt = el("td", "num");
        dt.append(makeDeltaPill(r.dailyUsage, r.prevUsage, (n) => fmtResourceVal(n, r.unit), "budget", baseline?.shortSha));
        const stCell = el("td", "num");
        const stText = t("status." + r.status) + " · " + r.usagePct.toFixed(1) + "%";
        stCell.append(el("span", "status-pill " + r.status, stText));
        tr.append(bc, el("td", "num", fmtResourceVal(r.dailyUsage, r.unit)), el("td", "num", fmtResourceVal(r.dailyLimit, r.unit)), dt, stCell);
      } else {
        const dt = el("td", "num");
        dt.append(makeDeltaPill(r.s.median, r.prevMed, fmtMs, "latency", baseline?.shortSha));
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
    const compareWrap = document.getElementById("compare-wrap");
    if (entries.length === 0) {
      if (compareWrap) compareWrap.hidden = true;
      sub.textContent = t("waitingSub");
      document.getElementById("chart-wrap").replaceChildren(el("div", "empty-state", t("emptySnapshots")));
      return;
    }
    const last = entries[entries.length - 1];
    const { entry: baseline, recentOffset } = getBaselineInfo(entries);
    if (compareWrap) {
      compareWrap.hidden = entries.length < 2;
      const recentBtn = compareWrap.querySelector('[data-compare="recent"]');
      const firstBtn = compareWrap.querySelector('[data-compare="first"]');
      if (recentBtn) {
        recentBtn.hidden = entries.length < 4;
        recentBtn.textContent = t("compare.recent", { n: recentOffset });
      }
      if (firstBtn) firstBtn.hidden = entries.length < 3;
      compareWrap.querySelectorAll("[data-compare]").forEach((b) => {
        b.classList.toggle("active", b.dataset.compare === state.compareMode);
      });
    }
    sub.textContent = t("headerSub", { repo: getRepo(), count: entries.length, sha: last.shortSha, date: fmtShortDate(last.timestamp) });
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === state.tab));
    document.querySelectorAll("[data-mode]").forEach((b) => b.classList.toggle("active", b.dataset.mode === state.sizeMode));
    document.querySelectorAll("[data-yscale]").forEach((b) => b.classList.toggle("active", b.dataset.yscale === state.yScale));
    document.getElementById("size-mode-wrap").style.display = state.tab === "core" || state.tab === "plugins" ? "inline-flex" : "none";
    document.getElementById("y-scale-wrap").style.display = state.tab === "d1" ? "none" : "inline-flex";
    renderKpis(entries, baseline);
    renderTable(entries, baseline);
  }

  async function boot() {
    initTheme();
    initLocale();
    document.querySelectorAll(".tab-btn").forEach((btn) => btn.addEventListener("click", () => { state.tab = btn.dataset.tab; state.selected = null; renderAll(); }));
    document.querySelectorAll("[data-mode]").forEach((btn) => btn.addEventListener("click", () => { state.sizeMode = btn.dataset.mode; renderAll(); }));
    document.querySelectorAll("[data-yscale]").forEach((btn) => btn.addEventListener("click", () => { state.yScale = btn.dataset.yscale; renderAll(); }));
    document.querySelectorAll("[data-compare]").forEach((btn) => btn.addEventListener("click", () => { state.compareMode = btn.dataset.compare; renderAll(); }));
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
