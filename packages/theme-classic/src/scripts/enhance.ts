function compactInlineScript(source: string): string {
  return source
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("//"))
    .join("\n");
}

export const HEAD_THEME_SCRIPT = compactInlineScript(`(() => {
  try {
    const saved = localStorage.getItem("rin-theme-mode");
    const pref = saved === "light" || saved === "dark" || saved === "auto" ? saved : "auto";
    const dark = pref === "dark" || (pref === "auto" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    const root = document.documentElement;
    root.dataset.colorPreference = pref;
    root.dataset.colorMode = dark ? "dark" : "light";
    root.classList.toggle("dark", dark);
  } catch {}
})();`);

export const BODY_ENHANCE_SCRIPT = compactInlineScript(`(() => {
  const root = document.documentElement;
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const applyMode = (pref) => {
    const valid = pref === "light" || pref === "dark" || pref === "auto" ? pref : "auto";
    const dark = valid === "dark" || (valid === "auto" && media.matches);
    root.dataset.colorPreference = valid;
    root.dataset.colorMode = dark ? "dark" : "light";
    root.classList.toggle("dark", dark);
    document.querySelectorAll("button[data-classic-mode]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.classicMode === valid));
    });
  };
  let saved = "auto";
  try { saved = localStorage.getItem("rin-theme-mode") || "auto"; } catch {}
  applyMode(saved);
  document.querySelectorAll("button[data-classic-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.classicMode || "auto";
      applyMode(mode);
      try { localStorage.setItem("rin-theme-mode", mode); } catch {}
    });
  });
  media.addEventListener("change", () => {
    if (root.dataset.colorPreference === "auto") applyMode("auto");
  });

  const header = document.querySelector(".classic-header");
  if (header) {
    const behavior = header.dataset.behavior || "fixed";
    const compactEls = header.querySelectorAll(".classic-compact-desktop, .classic-compact-mobile");
    let lastY = window.scrollY;
    const onScroll = () => {
      const y = window.scrollY;
      const nearTop = y <= 24;
      for (const el of compactEls) el.classList.toggle("is-scrolled", !nearTop);
      if (behavior === "reveal") header.classList.toggle("is-hidden", !nearTop && y >= lastY);
      lastY = y;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    const updateOffset = () => {
      root.style.setProperty("--header-scroll-offset", Math.ceil((header.getBoundingClientRect().height || 0) + 16) + "px");
    };
    updateOffset();
    if ("ResizeObserver" in window) new ResizeObserver(updateOffset).observe(header);
    window.addEventListener("resize", updateOffset);
  }

  document.querySelectorAll("[data-classic-menu-toggle]").forEach((toggle) => {
    const controlsId = toggle.getAttribute("aria-controls");
    const menu = controlsId ? document.getElementById(controlsId) : null;
    const backdrop = controlsId ? document.querySelector("[data-classic-menu-backdrop='" + controlsId + "']") : null;
    if (!menu) return;
    const setOpen = (open) => {
      toggle.setAttribute("aria-expanded", String(open));
      toggle.setAttribute("aria-label", open ? toggle.dataset.closeLabel || "Close menu" : toggle.dataset.openLabel || "Open menu");
      menu.classList.toggle("is-open", open);
      if (backdrop) backdrop.classList.toggle("is-open", open);
    };
    toggle.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setOpen(toggle.getAttribute("aria-expanded") !== "true");
    });
    if (backdrop) backdrop.addEventListener("click", () => setOpen(false));
    menu.querySelectorAll("a").forEach((a) => a.addEventListener("click", () => setOpen(false)));
    document.addEventListener("click", (ev) => {
      if (!toggle.contains(ev.target) && !menu.contains(ev.target)) setOpen(false);
    });
    document.addEventListener("keydown", (ev) => { if (ev.key === "Escape") setOpen(false); });
  });

  document.querySelectorAll("[data-classic-secret-admin]").forEach((el) => {
    let clicks = 0;
    let timer = 0;
    el.addEventListener("click", (ev) => {
      if (ev.target && ev.target.closest("a")) return;
      clicks += 1;
      clearTimeout(timer);
      if (clicks >= 3) {
        clicks = 0;
        const target = el.getAttribute("data-classic-secret-admin");
        if (target) window.location.assign(target);
        return;
      }
      timer = setTimeout(() => { clicks = 0; }, 800);
    });
  });

  document.addEventListener("click", (ev) => {
    document.querySelectorAll(".classic-rss-popover[open]").forEach((el) => {
      if (!el.contains(ev.target)) el.removeAttribute("open");
    });
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      document.querySelectorAll(".classic-rss-popover[open]").forEach((el) => el.removeAttribute("open"));
    }
  });

  const setGroupOpen = (group, open) => {
    const val = open ? "true" : "false";
    group.setAttribute("data-open", val);
    const btn = group.querySelector(":scope > .classic-toc-row > .classic-toc-toggle");
    if (btn) btn.setAttribute("aria-expanded", val);
  };

  const getAncestorGroups = (el, stopAt) => {
    const out = [];
    let cur = el ? el.closest(".classic-toc-group") : null;
    while (cur && (!stopAt || stopAt.contains(cur))) {
      out.push(cur);
      cur = cur.parentElement ? cur.parentElement.closest(".classic-toc-group") : null;
    }
    return out;
  };

  const resolveTargetHeading = (link) => {
    const href = link ? link.getAttribute("href") || "" : "";
    if (!href.startsWith("#") || href.length <= 1) return null;
    const rawId = href.slice(1);
    let decoded = rawId;
    try { decoded = decodeURIComponent(rawId); } catch {}
    return document.getElementById(decoded) || document.getElementById(rawId);
  };

  const scrollToHeading = (target) => {
    if (!target) return;
    const offset = parseFloat(getComputedStyle(root).getPropertyValue("--header-scroll-offset")) || 96;
    const top = Math.max(0, window.scrollY + target.getBoundingClientRect().top - offset);
    window.scrollTo({ top, behavior: reducedMotion.matches ? "auto" : "smooth" });
    if (target.id && window.history && window.history.replaceState) {
      try {
        const hash = "#" + encodeURIComponent(target.id);
        if (window.location.hash !== hash) window.history.replaceState(null, "", hash);
      } catch {}
    }
  };

  const mobileToc = document.querySelector(".classic-mobile-toc");
  if (mobileToc) {
    mobileToc.addEventListener("click", (ev) => {
      const btn = ev.target && ev.target.closest(".classic-toc-toggle");
      if (btn) {
        const group = btn.closest(".classic-toc-group");
        if (group) setGroupOpen(group, group.getAttribute("data-open") !== "true");
        return;
      }
      const link = ev.target && ev.target.closest("a.classic-toc-link");
      if (link) {
        const target = resolveTargetHeading(link);
        mobileToc.removeAttribute("open");
        if (target) {
          ev.preventDefault();
          scrollToHeading(target);
        }
      }
    });
  }

  const desktopToc = document.querySelector(".classic-desktop-toc");
  if (desktopToc) {
    const tocList = desktopToc.querySelector(".classic-toc-list");
    const groups = Array.from(desktopToc.querySelectorAll(".classic-toc-group"));
    const pairs = Array.from(desktopToc.querySelectorAll("a.classic-toc-link[href^='#']"))
      .map((link) => {
        const heading = resolveTargetHeading(link);
        return heading ? { link, heading } : null;
      })
      .filter(Boolean);
    const manualClosed = new Set();
    let lastActiveLink = null;
    let clickLockUntil = 0;

    const applyActive = (activeLink) => {
      if (!activeLink) return;
      const activeGroups = new Set(getAncestorGroups(activeLink, desktopToc));
      for (const g of Array.from(manualClosed)) {
        if (!activeGroups.has(g)) manualClosed.delete(g);
      }
      for (const p of pairs) {
        if (p.link === activeLink) p.link.setAttribute("aria-current", "location");
        else p.link.removeAttribute("aria-current");
      }
      for (const g of groups) {
        const inBranch = activeGroups.has(g);
        if (inBranch) g.setAttribute("data-active-branch", "true");
        else g.removeAttribute("data-active-branch");
        setGroupOpen(g, inBranch && !manualClosed.has(g));
      }
      if (activeLink !== lastActiveLink && tocList && tocList.scrollHeight > tocList.clientHeight) {
        const listRect = tocList.getBoundingClientRect();
        const linkRect = activeLink.getBoundingClientRect();
        if (linkRect.top < listRect.top + 28 || linkRect.bottom > listRect.bottom - 28) {
          const top = tocList.scrollTop + (linkRect.top - listRect.top) - (tocList.clientHeight - linkRect.height) / 2;
          tocList.scrollTo({ top: Math.max(0, top), behavior: reducedMotion.matches ? "auto" : "smooth" });
        }
      }
      lastActiveLink = activeLink;
    };

    const syncToc = () => {
      if (!pairs.length || Date.now() < clickLockUntil) return;
      const triggerY = (parseFloat(getComputedStyle(root).getPropertyValue("--header-scroll-offset")) || 96) + 24;
      let chosen = pairs[0];
      if (window.innerHeight + window.scrollY >= root.scrollHeight - 4) {
        chosen = pairs[pairs.length - 1];
      } else {
        for (const p of pairs) {
          if (p.heading.getBoundingClientRect().top <= triggerY) chosen = p;
          else break;
        }
      }
      applyActive(chosen.link);
    };

    let rafId = 0;
    const scheduleSync = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => { rafId = 0; syncToc(); });
    };

    desktopToc.addEventListener("click", (ev) => {
      const btn = ev.target && ev.target.closest(".classic-toc-toggle");
      if (btn) {
        const group = btn.closest(".classic-toc-group");
        if (!group) return;
        const nextOpen = group.getAttribute("data-open") !== "true";
        if (nextOpen) manualClosed.delete(group);
        else manualClosed.add(group);
        setGroupOpen(group, nextOpen);
        return;
      }
      const link = ev.target && ev.target.closest("a.classic-toc-link");
      if (link) {
        const target = resolveTargetHeading(link);
        for (const g of getAncestorGroups(link, desktopToc)) manualClosed.delete(g);
        if (target) {
          ev.preventDefault();
          clickLockUntil = Date.now() + 500;
          applyActive(link);
          scrollToHeading(target);
        } else {
          applyActive(link);
        }
      }
    });

    window.addEventListener("scroll", scheduleSync, { passive: true });
    window.addEventListener("resize", scheduleSync, { passive: true });
    window.addEventListener("hashchange", scheduleSync);
    syncToc();
  }
})();`);
