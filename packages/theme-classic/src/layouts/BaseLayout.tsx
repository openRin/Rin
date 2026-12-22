import { buildLocalizedPath } from "@openrin/i18n/routing";
import { InlineScript, InlineStyle, type SsrNode } from "@openrin/jsx";
import type { ThemeRenderContext, ThemeSiteViewModel } from "@openrin/theme-sdk";
import { ClassicFooter } from "../components/ClassicFooter.tsx";
import { ClassicHeader } from "../components/ClassicHeader.tsx";
import { getClassicLabels } from "../labels.ts";
import { BODY_ENHANCE_SCRIPT, HEAD_THEME_SCRIPT } from "../scripts/enhance.ts";
import { resolveClassicPalette } from "../theme-color.ts";

type ClassicRenderContext = ThemeRenderContext & {
  pageBanner?: SsrNode;
  pageBeforeMain?: SsrNode;
  pageSidebarLeft?: SsrNode;
  pageSidebarRight?: SsrNode;
  pageAfterMain?: SsrNode;
  footerExtra?: SsrNode;
};

interface Props {
  site: ThemeSiteViewModel;
  render: ClassicRenderContext;
  headerActions?: SsrNode;
  title?: string;
  description?: string;
  ogImage?: string;
  ogType?: "website" | "article";
  hasMath?: boolean;
  wideLayout?: boolean;
  children?: SsrNode;
}

type SiteFaviconVariants = {
  sm?: string;
  md?: string;
  apple?: string;
};

type SiteWithFaviconVariants = ThemeSiteViewModel & {
  siteFaviconVariants?: SiteFaviconVariants;
};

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
  hasMath: _hasMath = false,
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
  const isSvgFavicon = Boolean(faviconHref) && /\.svg(?:$|[?#])/i.test(faviconHref);
  const faviconVariants = !isSvgFavicon
    ? (site as SiteWithFaviconVariants).siteFaviconVariants
    : undefined;
  const faviconSm = faviconVariants?.sm?.trim() || "";
  const faviconMd = faviconVariants?.md?.trim() || "";
  const faviconApple = faviconVariants?.apple?.trim() || "";
  const hasFaviconVariants = Boolean(faviconSm || faviconMd || faviconApple);
  const appleTouchHref = faviconApple || faviconHref;
  const canonicalUrl = `${render.origin}${render.pathname}`;
  const resolvedOgImage = ogImage
    ? ogImage.startsWith("http://") || ogImage.startsWith("https://")
      ? ogImage
      : `${render.origin}${ogImage.startsWith("/") ? ogImage : `/${ogImage}`}`
    : site.siteAvatar || "";

  const paletteCss =
    palette.theme !== "#fc466b"
      ? `html.theme-classic { --classic-theme: ${palette.theme}; --classic-theme-rgb: ${palette.themeRgb}; --classic-theme-hover: ${palette.hover}; --classic-theme-active: ${palette.active}; --rin-accent-text: ${palette.text}; --rin-accent-solid: ${palette.solid}; --rin-accent: ${palette.solid}; --rin-accent-foreground: ${palette.solidForeground}; } html.theme-classic.dark, html.theme-classic[data-color-mode="dark"] { --classic-theme: ${palette.darkSolid}; --classic-theme-rgb: ${palette.darkThemeRgb}; --classic-theme-hover: ${palette.darkHover}; --classic-theme-active: ${palette.darkActive}; --rin-accent-text: ${palette.darkText}; --rin-accent-solid: ${palette.darkSolid}; --rin-accent: ${palette.darkSolid}; --rin-accent-foreground: ${palette.darkSolidForeground}; }`
      : "";

  const hasSidebarLeft = Boolean(render.pageSidebarLeft);
  const hasSidebarRight = Boolean(render.pageSidebarRight);
  const hasSidebars = hasSidebarLeft || hasSidebarRight;
  const mainBody: SsrNode =
    render.pageBeforeMain || render.pageAfterMain ? (
      <>
        {render.pageBeforeMain ? (
          <div class="rin-slot-before-main">{render.pageBeforeMain}</div>
        ) : null}
        {children}
        {render.pageAfterMain ? (
          <div class="rin-slot-after-main">{render.pageAfterMain}</div>
        ) : null}
      </>
    ) : (
      (children ?? null)
    );
  const wrappedMain: SsrNode = hasSidebars ? (
    <div class="classic-slot-shell classic-page-shell classic-show">
      <div
        class="rin-slot-layout classic-slot-layout"
        data-has-left={hasSidebarLeft ? "true" : undefined}
        data-has-right={hasSidebarRight ? "true" : undefined}
      >
        {hasSidebarLeft ? (
          <aside class="rin-slot-sidebar rin-slot-sidebar--left">{render.pageSidebarLeft}</aside>
        ) : null}
        <div class="rin-slot-main">{mainBody}</div>
        {hasSidebarRight ? (
          <aside class="rin-slot-sidebar rin-slot-sidebar--right">{render.pageSidebarRight}</aside>
        ) : null}
      </div>
    </div>
  ) : wideLayout ? (
    mainBody
  ) : (
    <div class="classic-wauto classic-page-shell classic-show">{mainBody}</div>
  );

  return (
    <html
      lang={site.locale}
      class="theme-classic"
      data-color-mode="light"
      data-color-preference="auto"
      data-header-behavior={headerBehavior}
    >
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        {hasFaviconVariants ? (
          <>
            {faviconSm ? (
              <link
                rel="icon"
                href={faviconSm}
                sizes="32x32"
                type={inferFaviconMimeType(faviconSm)}
              />
            ) : null}
            {faviconMd ? (
              <link
                rel="icon"
                href={faviconMd}
                sizes="64x64"
                type={inferFaviconMimeType(faviconMd)}
              />
            ) : null}
            {!faviconSm && !faviconMd && faviconHref ? (
              <link rel="icon" href={faviconHref} type={inferFaviconMimeType(faviconHref)} />
            ) : null}
            {appleTouchHref ? (
              <link rel="apple-touch-icon" href={appleTouchHref} sizes="180x180" />
            ) : null}
          </>
        ) : faviconHref ? (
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

        {render.pageBanner ? (
          <div class="rin-slot-banner classic-wauto classic-slot-banner">{render.pageBanner}</div>
        ) : null}

        <main id="main" class="classic-main" tabindex={-1}>
          {wrappedMain}
        </main>

        <ClassicFooter site={site} labels={labels} footerExtra={render.footerExtra} />
        <InlineScript code={BODY_ENHANCE_SCRIPT} />
        {render.bodyEndAssets}
        {render.bodyEndExtra}
      </body>
    </html>
  );
}
