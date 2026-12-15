import { buildLocalizedPath } from "@rin/i18n/routing";
import {
  cx,
  InlineScript,
  InlineStyle,
  type SsrNode,
  type ThemeRenderContext,
  type ThemeSiteViewModel,
} from "@rin/theme-sdk";
import { getShiueLabels } from "../labels.ts";

interface Props {
  site: ThemeSiteViewModel;
  render: ThemeRenderContext;
  headerActions?: SsrNode;
  title?: string;
  description?: string;
  ogImage?: string;
  ogType?: "website" | "article";
  hasMath?: boolean;
  canonicalPath?: string;
  isFeed?: boolean;
  children?: SsrNode;
}

const HEAD_THEME_SCRIPT = `(() => {
  try {
    const saved = localStorage.getItem("rin-theme-mode");
    const pref = saved === "light" || saved === "dark" || saved === "auto" ? saved : "auto";
    const dark = pref === "dark" || (pref === "auto" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    const root = document.documentElement;
    root.dataset.colorPreference = pref;
    root.dataset.colorMode = dark ? "dark" : "light";
    root.classList.toggle("dark", dark);
  } catch {}
})();`;

const BODY_ENHANCE_SCRIPT = `(() => {
  const root = document.documentElement;
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const applyMode = (pref) => {
    const valid = pref === "light" || pref === "dark" || pref === "auto" ? pref : "auto";
    const dark = valid === "dark" || (valid === "auto" && media.matches);
    root.dataset.colorPreference = valid;
    root.dataset.colorMode = dark ? "dark" : "light";
    root.classList.toggle("dark", dark);
    document.querySelectorAll("button[data-shiue-mode]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.shiueMode === valid));
    });
  };
  let saved = "auto";
  try { saved = localStorage.getItem("rin-theme-mode") || "auto"; } catch {}
  applyMode(saved);
  document.querySelectorAll("button[data-shiue-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.shiueMode || "auto";
      applyMode(mode);
      try { localStorage.setItem("rin-theme-mode", mode); } catch {}
    });
  });
  media.addEventListener("change", () => {
    if (root.dataset.colorPreference === "auto") applyMode("auto");
  });
  new MutationObserver(() => {
    const isDark = root.classList.contains("dark");
    const expected = isDark ? "dark" : "light";
    if (root.dataset.colorMode !== expected) root.dataset.colorMode = expected;
  }).observe(root, { attributes: true, attributeFilter: ["class"] });

  const header = document.querySelector(".shiue-header");
  const updateHeaderScroll = () => {
    if (header) header.classList.toggle("is-scrolled", window.scrollY > 24);
  };
  window.addEventListener("scroll", updateHeaderScroll, { passive: true });
  updateHeaderScroll();

  const navToggle = header && header.querySelector(".shiue-nav-toggle");
  const nav = header && header.querySelector(".shiue-nav");
  if (header && navToggle && nav) {
    const mobileQuery = window.matchMedia("(max-width: 600px)");
    const setMenuOpen = (open) => {
      const active = mobileQuery.matches && open;
      navToggle.setAttribute("aria-expanded", String(active));
      navToggle.setAttribute("aria-label", active ? navToggle.dataset.closeLabel || "Close menu" : navToggle.dataset.openLabel || "Open menu");
    };
    navToggle.hidden = false;
    header.classList.add("is-menu-ready");
    setMenuOpen(false);
    navToggle.addEventListener("click", () => setMenuOpen(navToggle.getAttribute("aria-expanded") !== "true"));
    document.addEventListener("click", (ev) => {
      if (!navToggle.contains(ev.target) && !nav.contains(ev.target)) setMenuOpen(false);
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") setMenuOpen(false);
    });
    mobileQuery.addEventListener("change", () => setMenuOpen(false));
  }

  document.querySelectorAll("[data-shiue-masonry]").forEach((container) => {
    if (!(container instanceof HTMLElement)) return;
    let rafId = 0;
    const layout = () => {
      rafId = 0;
      const cards = Array.from(container.children).filter((el) => el instanceof HTMLElement);
      if (!cards.length) return;
      const width = container.clientWidth;
      if (!width) return;
      const styles = getComputedStyle(container);
      const gap = parseFloat(styles.gap) || 24;
      const minWidth = parseFloat(styles.getPropertyValue("--shiue-card-min")) || 260;
      const maxCols = parseInt(styles.getPropertyValue("--shiue-columns-max"), 10) || 4;
      const cols = Math.max(1, Math.min(maxCols, Math.floor((width + gap) / (minWidth + gap))));
      const cardWidth = (width - gap * (cols - 1)) / cols;
      container.classList.add("is-masonry");
      for (const card of cards) {
        card.style.position = "absolute";
        card.style.width = cardWidth + "px";
      }
      const heights = new Array(cols).fill(0);
      for (const card of cards) {
        const h = card.getBoundingClientRect().height;
        const col = heights.indexOf(Math.min(...heights));
        card.style.left = col * (cardWidth + gap) + "px";
        card.style.top = heights[col] + "px";
        heights[col] += h + gap;
      }
      container.style.height = Math.max(0, ...heights) - gap + "px";
    };
    const schedule = () => { if (!rafId) rafId = requestAnimationFrame(layout); };
    if ("ResizeObserver" in window) {
      const ro = new ResizeObserver(schedule);
      ro.observe(container);
      for (const child of container.children) ro.observe(child);
    } else {
      window.addEventListener("resize", schedule, { passive: true });
    }
    container.addEventListener("load", schedule, true);
    schedule();
  });

  const desktopToc = document.querySelector(".shiue-desktop-toc");
  if (desktopToc && "IntersectionObserver" in window) {
    const links = Array.from(desktopToc.querySelectorAll("a[href^='#']"));
    const headings = links.map((a) => document.getElementById((a.getAttribute("href") || "").slice(1))).filter(Boolean);
    if (headings.length) {
      const observer = new IntersectionObserver((entries) => {
        const visible = entries.find((e) => e.isIntersecting);
        if (!visible) return;
        const activeId = visible.target.id;
        for (const link of links) {
          if ((link.getAttribute("href") || "").slice(1) === activeId) link.setAttribute("aria-current", "location");
          else link.removeAttribute("aria-current");
        }
      }, { rootMargin: "-96px 0px -65% 0px" });
      for (const h of headings) observer.observe(h);
    }
  }
})();`;

export function BaseLayout({
  site,
  render,
  headerActions,
  title,
  description,
  ogImage,
  ogType = "website",
  hasMath = false,
  canonicalPath,
  isFeed = false,
  children,
}: Props) {
  const labels = getShiueLabels(site.locale);
  const pageTitle = title ? `${title} · ${site.siteName}` : site.siteName;
  const pageDesc = description || site.siteDescription;
  const accentColor =
    typeof site.themeSettings.accentColor === "string" ? site.themeSettings.accentColor : "#d61c59";
  const maxColumns =
    typeof site.themeSettings.maxColumns === "string" ? site.themeSettings.maxColumns : "4";
  const footerSince =
    typeof site.themeSettings.footerSince === "string" && site.themeSettings.footerSince.trim()
      ? site.themeSettings.footerSince.trim()
      : "2020";
  const currentYear = String(new Date().getFullYear());
  const yearRange = footerSince === currentYear ? currentYear : `${footerSince}–${currentYear}`;

  const rssHref = buildLocalizedPath("/rss.xml", site.locale, site.defaultLocale);
  const homeHref = buildLocalizedPath("/", site.locale, site.defaultLocale);
  const canonicalUrl = `${render.origin}${canonicalPath ?? render.pathname}`;
  const resolvedOgImage = ogImage
    ? ogImage.startsWith("http://") || ogImage.startsWith("https://")
      ? ogImage
      : `${render.origin}${ogImage.startsWith("/") ? ogImage : `/${ogImage}`}`
    : site.siteAvatar || "";

  const inlineTokenVars = [
    accentColor && accentColor.toLowerCase() !== "#d61c59"
      ? `--shiue-accent-text: ${accentColor};`
      : "",
    maxColumns !== "4" ? `--shiue-columns-max: ${maxColumns};` : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <html
      lang={site.locale}
      class="theme-shiue"
      data-color-mode="light"
      data-color-preference="auto"
    >
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
        <title>{pageTitle}</title>
        <meta name="description" content={pageDesc} />
        <link rel="canonical" href={canonicalUrl} />
        <meta property="og:site_name" content={site.siteName} />
        <meta property="og:title" content={pageTitle} />
        <meta property="og:description" content={pageDesc} />
        <meta property="og:type" content={ogType} />
        <meta property="og:url" content={canonicalUrl} />
        {resolvedOgImage ? <meta property="og:image" content={resolvedOgImage} /> : null}
        <meta name="twitter:card" content={resolvedOgImage ? "summary_large_image" : "summary"} />
        <meta name="twitter:title" content={pageTitle} />
        <meta name="twitter:description" content={pageDesc} />
        {resolvedOgImage ? <meta name="twitter:image" content={resolvedOgImage} /> : null}
        <link rel="alternate" type="application/rss+xml" title={site.siteName} href={rssHref} />
        {site.localeLinks.map((link) => (
          <link rel="alternate" hreflang={link.locale} href={`${render.origin}${link.href}`} />
        ))}
        {hasMath ? (
          <link
            rel="stylesheet"
            href="https://cdn.jsdelivr.net/npm/katex@0.16.25/dist/katex.min.css"
            crossorigin="anonymous"
          />
        ) : null}
        {render.headAssets}
        <InlineScript code={HEAD_THEME_SCRIPT} />
        {inlineTokenVars ? <InlineStyle css={`html.theme-shiue { ${inlineTokenVars} }`} /> : null}
        {render.headExtra}
      </head>
      <body>
        <a class="shiue-skip-link" href="#main">
          {labels.skipToContent}
        </a>

        <header class="shiue-header">
          <a class="shiue-site-name" href={homeHref}>
            {site.siteName}
          </a>

          <div class="shiue-header-right">
            <button
              class="shiue-nav-toggle"
              type="button"
              aria-label={labels.menuOpen}
              aria-expanded="false"
              aria-controls="shiue-site-nav"
              data-open-label={labels.menuOpen}
              data-close-label={labels.menuClose}
              hidden
            >
              <span class="shiue-nav-icon" aria-hidden="true" />
            </button>

            <nav id="shiue-site-nav" class="shiue-nav" aria-label="Main navigation">
              {site.navItems.map((item) => (
                <a href={item.href} aria-current={item.active ? "page" : undefined}>
                  {item.label}
                </a>
              ))}
            </nav>

            {headerActions}
          </div>
        </header>

        <main id="main" class={cx("shiue-main", isFeed && "shiue-main--feed")} tabindex={-1}>
          {children}
        </main>

        <footer class="shiue-footer">
          <p>
            © {yearRange} {site.siteName}
            <span class="shiue-footer-dot" aria-hidden="true">
              ·
            </span>
            <span>Rin Next / Shiue</span>
            <span class="shiue-footer-dot" aria-hidden="true">
              ·
            </span>
            <a href={rssHref}>RSS</a>
            {site.embeddedAdminEnabled ? (
              <>
                <span class="shiue-footer-dot" aria-hidden="true">
                  ·
                </span>
                <a href="/admin/">{site.t("nav.admin")}</a>
              </>
            ) : null}
          </p>

          <fieldset
            class="shiue-color-modes border-0 p-0 m-0"
            data-shiue-appearance
            aria-label={labels.appearanceGroup}
          >
            <button type="button" data-shiue-mode="light" aria-pressed="false">
              {labels.light}
            </button>
            <button type="button" data-shiue-mode="auto" aria-pressed="true">
              {labels.system}
            </button>
            <button type="button" data-shiue-mode="dark" aria-pressed="false">
              {labels.dark}
            </button>
          </fieldset>
        </footer>

        <InlineScript code={BODY_ENHANCE_SCRIPT} />
        {render.bodyEndAssets}
        {render.bodyEndExtra}
      </body>
    </html>
  );
}
