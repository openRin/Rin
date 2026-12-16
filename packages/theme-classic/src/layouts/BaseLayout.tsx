import { buildLocalizedPath } from "@openrin/i18n/routing";
import {
  InlineScript,
  InlineStyle,
  type SsrNode,
  type ThemeRenderContext,
  type ThemeSiteViewModel,
} from "@openrin/theme-sdk";
import { ClassicFooter } from "../components/ClassicFooter.tsx";
import { ClassicHeader } from "../components/ClassicHeader.tsx";
import { getClassicLabels } from "../labels.ts";
import { resolveClassicPalette } from "../theme-color.ts";

interface Props {
  site: ThemeSiteViewModel;
  render: ThemeRenderContext;
  headerActions?: SsrNode;
  title?: string;
  description?: string;
  ogImage?: string;
  ogType?: "website" | "article";
  hasMath?: boolean;
  wideLayout?: boolean;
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
      if (behavior === "reveal") {
        const scrollingUp = y < lastY;
        header.classList.toggle("is-hidden", !nearTop && !scrollingUp);
      }
      lastY = y;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();

    const updateOffset = () => {
      const h = header.getBoundingClientRect().height || 0;
      root.style.setProperty("--header-scroll-offset", Math.ceil(h + 16) + "px");
    };
    updateOffset();
    if ("ResizeObserver" in window) {
      new ResizeObserver(updateOffset).observe(header);
    }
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
    if (backdrop) {
      backdrop.addEventListener("click", () => setOpen(false));
    }
    menu.querySelectorAll("a").forEach((a) => {
      a.addEventListener("click", () => setOpen(false));
    });
    document.addEventListener("click", (ev) => {
      if (!toggle.contains(ev.target) && !menu.contains(ev.target)) setOpen(false);
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") setOpen(false);
    });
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

  const mobileToc = document.querySelector(".classic-mobile-toc");
  if (mobileToc) {
    mobileToc.querySelectorAll("a[href^='#']").forEach((link) => {
      link.addEventListener("click", () => {
        mobileToc.removeAttribute("open");
      });
    });
  }

  const desktopToc = document.querySelector(".classic-desktop-toc");
  if (desktopToc && "IntersectionObserver" in window) {
    const links = Array.from(desktopToc.querySelectorAll("a[href^='#']"));
    const headings = links.map((a) => document.getElementById((a.getAttribute("href") || "").slice(1))).filter(Boolean);
    if (headings.length) {
      const observer = new IntersectionObserver((entries) => {
        const visible = entries.find((e) => e.isIntersecting);
        if (!visible) return;
        const activeId = visible.target.id;
        for (const link of links) {
          const isMatch = (link.getAttribute("href") || "").slice(1) === activeId;
          if (isMatch) {
            link.setAttribute("aria-current", "location");
            const group = link.closest(".classic-toc-group");
            if (group) group.setAttribute("open", "");
          } else {
            link.removeAttribute("aria-current");
          }
        }
      }, { rootMargin: "-96px 0px -65% 0px" });
      for (const h of headings) observer.observe(h);
    }
  }
})();`;

function inferFaviconMimeType(href: string): string | undefined {
  const clean = href.split(/[?#]/, 1)[0]?.toLowerCase() ?? "";
  if (clean.endsWith(".webp")) return "image/webp";
  if (clean.endsWith(".png")) return "image/png";
  if (clean.endsWith(".svg")) return "image/svg+xml";
  if (clean.endsWith(".ico")) return "image/x-icon";
  return undefined;
}

export function BaseLayout({
  site,
  render,
  headerActions,
  title,
  description,
  ogImage,
  ogType = "website",
  hasMath = false,
  wideLayout = false,
  children,
}: Props) {
  const labels = getClassicLabels(site.locale);
  const pageTitle = title ? `${title} - ${site.siteName}` : site.siteName;
  const pageDesc = description || site.siteDescription;
  const palette = resolveClassicPalette(site.themeSettings.accentColor);
  const isCompact = site.themeSettings.headerLayout === "compact";
  const rawBehavior = site.themeSettings.headerBehavior;
  const headerBehavior =
    rawBehavior === "static" || rawBehavior === "reveal" ? rawBehavior : "fixed";
  const rssHref = buildLocalizedPath("/rss.xml", site.locale, site.defaultLocale);
  const faviconHref = site.siteFavicon?.trim() || "";
  const canonicalUrl = `${render.origin}${render.pathname}`;
  const resolvedOgImage = ogImage
    ? ogImage.startsWith("http://") || ogImage.startsWith("https://")
      ? ogImage
      : `${render.origin}${ogImage.startsWith("/") ? ogImage : `/${ogImage}`}`
    : site.siteAvatar || "";

  const paletteCss =
    palette.theme !== "#fc466b"
      ? `html.theme-classic { --classic-theme: ${palette.theme}; --classic-theme-rgb: ${palette.themeRgb}; --classic-theme-hover: ${palette.hover}; --classic-theme-active: ${palette.active}; --rin-accent: ${palette.theme}; }`
      : "";

  return (
    <html
      lang={site.locale}
      class="theme-classic"
      data-color-mode="light"
      data-color-preference="auto"
    >
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        {faviconHref ? (
          <>
            <link rel="icon" href={faviconHref} type={inferFaviconMimeType(faviconHref)} />
            <link rel="apple-touch-icon" href={faviconHref} />
          </>
        ) : (
          <link rel="icon" href="data:," />
        )}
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
        {paletteCss ? <InlineStyle css={paletteCss} /> : null}
        {render.headExtra}
      </head>
      <body>
        <a href="#main" class="sr-only classic-skip-link">
          {labels.skipToContent}
        </a>

        <ClassicHeader site={site} labels={labels} isCompact={isCompact} behavior={headerBehavior}>
          {headerActions}
        </ClassicHeader>

        <main id="main" class="classic-main" tabindex={-1}>
          {wideLayout ? (
            children
          ) : (
            <div class="classic-wauto classic-page-shell classic-show">{children}</div>
          )}
        </main>

        <ClassicFooter site={site} labels={labels} />
        <InlineScript code={BODY_ENHANCE_SCRIPT} />
        {render.bodyEndAssets}
        {render.bodyEndExtra}
      </body>
    </html>
  );
}
