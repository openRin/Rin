import { buildLocalizedPath } from "@rin/i18n/routing";
import {
  InlineScript,
  InlineStyle,
  type SsrNode,
  type ThemeRenderContext,
  type ThemeSiteViewModel,
} from "@rin/theme-sdk";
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
  canonicalPath?: string;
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
  const compactHeader = document.querySelector(".classic-compact-header");
  if (compactHeader) {
    const onScroll = () => compactHeader.classList.toggle("is-scrolled", window.scrollY > 16);
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
  }
  const menuToggle = document.querySelector("[data-classic-menu-toggle]");
  const mobileMenu = document.getElementById("classic-mobile-menu");
  if (menuToggle && mobileMenu) {
    const setMenuOpen = (open) => {
      menuToggle.setAttribute("aria-expanded", String(open));
      menuToggle.setAttribute("aria-label", open ? menuToggle.dataset.closeLabel || "Close menu" : menuToggle.dataset.openLabel || "Open menu");
      mobileMenu.classList.toggle("hidden", !open);
      mobileMenu.classList.toggle("flex", open);
    };
    menuToggle.addEventListener("click", () => setMenuOpen(menuToggle.getAttribute("aria-expanded") !== "true"));
    document.addEventListener("click", (ev) => {
      if (!menuToggle.contains(ev.target) && !mobileMenu.contains(ev.target)) setMenuOpen(false);
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") setMenuOpen(false);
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
  wideLayout = false,
  children,
}: Props) {
  const labels = getClassicLabels(site.locale);
  const pageTitle = title ? `${title} - ${site.siteName}` : site.siteName;
  const pageDesc = description || site.siteDescription;
  const palette = resolveClassicPalette(site.themeSettings.accentColor);
  const isCompact = site.themeSettings.headerLayout === "compact";
  const rssHref = buildLocalizedPath("/rss.xml", site.locale, site.defaultLocale);
  const canonicalUrl = `${render.origin}${canonicalPath ?? render.pathname}`;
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
        {paletteCss ? <InlineStyle css={paletteCss} /> : null}
        {render.headExtra}
      </head>
      <body class="min-h-screen flex flex-col bg-[var(--classic-bg)] text-[var(--classic-text)] antialiased">
        <a
          href="#main"
          class="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-50 focus:rounded-full focus:bg-[var(--classic-surface)] focus:px-4 focus:py-2 focus:text-sm focus:shadow-lg"
        >
          {labels.skipToContent}
        </a>

        <ClassicHeader site={site} labels={labels} isCompact={isCompact}>
          {headerActions}
        </ClassicHeader>

        <main id="main" class="flex-1 w-full" tabindex={-1}>
          {wideLayout ? (
            children
          ) : (
            <div class="rin-classic-wauto px-4 md:px-0 py-6 rin-classic-show">{children}</div>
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
