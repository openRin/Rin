import { buildLocalizedPath } from "@openrin/i18n/routing";
import { InlineScript, InlineStyle, type SsrNode } from "@openrin/jsx";
import type { ThemeRenderContext, ThemeSiteViewModel } from "@openrin/theme-sdk";
import { ClassicFooter } from "../components/ClassicFooter.tsx";
import { ClassicHeader } from "../components/ClassicHeader.tsx";
import { getClassicLabels } from "../labels.ts";
import { BODY_ENHANCE_SCRIPT, HEAD_THEME_SCRIPT } from "../scripts/enhance.ts";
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
