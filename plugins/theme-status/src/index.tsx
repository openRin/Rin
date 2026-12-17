import { LOCALE_LABELS, type SupportedLocale } from "@openrin/contracts";
import { buildLocalizedPath } from "@openrin/i18n/routing";
import {
  Column,
  defineTheme,
  Icon,
  InlineScript,
  type NotFoundPageViewModel,
  type SsrNode,
  Text,
  type ThemeLayoutProps,
  type ThemePageProps,
} from "@openrin/theme-sdk";
import { Activity, Monitor, Moon, Sun } from "lucide";
import { themeStatusMeta, themeStatusSettingsSchema } from "./meta.ts";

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

const BODY_THEME_SCRIPT = `(() => {
  const root = document.documentElement;
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const applyMode = (pref) => {
    const valid = pref === "light" || pref === "dark" || pref === "auto" ? pref : "auto";
    const dark = valid === "dark" || (valid === "auto" && media.matches);
    root.dataset.colorPreference = valid;
    root.dataset.colorMode = dark ? "dark" : "light";
    root.classList.toggle("dark", dark);
    document.querySelectorAll("button[data-status-mode]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.statusMode === valid));
    });
  };
  let saved = "auto";
  try { saved = localStorage.getItem("rin-theme-mode") || "auto"; } catch {}
  applyMode(saved);
  document.querySelectorAll("button[data-status-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.statusMode || "auto";
      applyMode(mode);
      try { localStorage.setItem("rin-theme-mode", mode); } catch {}
    });
  });
  media.addEventListener("change", () => {
    if (root.dataset.colorPreference === "auto") applyMode("auto");
  });
})();`;

const STATUS_THEME_LABELS: Record<
  SupportedLocale,
  {
    skipToContent: string;
    autoMode: string;
    lightMode: string;
    darkMode: string;
    poweredBy: string;
  }
> = {
  en: {
    skipToContent: "Skip to content",
    autoMode: "System",
    lightMode: "Light",
    darkMode: "Dark",
    poweredBy: "Powered by Rin Edge Status",
  },
  "zh-CN": {
    skipToContent: "跳到正文",
    autoMode: "跟随系统",
    lightMode: "浅色",
    darkMode: "深色",
    poweredBy: "由 Rin Edge Status 驱动",
  },
  "zh-TW": {
    skipToContent: "跳至主要內容",
    autoMode: "跟隨系統",
    lightMode: "淺色",
    darkMode: "深色",
    poweredBy: "由 Rin Edge Status 驅動",
  },
  ja: {
    skipToContent: "本文へスキップ",
    autoMode: "システム",
    lightMode: "ライト",
    darkMode: "ダーク",
    poweredBy: "Powered by Rin Edge Status",
  },
};

function inferFaviconMimeType(href: string): string | undefined {
  const clean = href.split(/[?#]/, 1)[0]?.toLowerCase() ?? "";
  if (clean.endsWith(".webp")) return "image/webp";
  if (clean.endsWith(".png")) return "image/png";
  if (clean.endsWith(".svg")) return "image/svg+xml";
  if (clean.endsWith(".ico")) return "image/x-icon";
  return undefined;
}

export function StatusLayout({
  site,
  render,
  headerActions,
  title,
  description,
  children,
}: ThemeLayoutProps): SsrNode {
  const labels = STATUS_THEME_LABELS[site.locale] ?? STATUS_THEME_LABELS.en;
  const pageTitle = title ? `${title} - ${site.siteName}` : site.siteName;
  const pageDesc = description || site.siteDescription;
  const faviconHref = site.siteFavicon?.trim() || "";
  const canonicalUrl = `${render.origin}${render.pathname}`;
  const tagline = String(site.themeSettings.brandTagline ?? "").trim();
  const compactMode = Boolean(site.themeSettings.compactMode);
  const customFooter = String(site.themeSettings.footerText ?? "").trim();
  const homeHref = buildLocalizedPath("/", site.locale, site.defaultLocale);

  return (
    <html
      lang={site.locale}
      class={compactMode ? "theme-status is-compact" : "theme-status"}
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
        <meta property="og:type" content="website" />
        <meta property="og:url" content={canonicalUrl} />
        {site.localeLinks.map((link) => (
          <link rel="alternate" hreflang={link.locale} href={`${render.origin}${link.href}`} />
        ))}
        {render.headAssets}
        <InlineScript code={HEAD_THEME_SCRIPT} />
        {render.headExtra}
      </head>
      <body class="status-theme-body">
        <a href="#main" class="sr-only status-skip-link">
          {labels.skipToContent}
        </a>

        <header class="status-topbar">
          <div class="status-topbar-inner">
            <a href={homeHref} class="status-brand">
              <span class="status-brand-mark" aria-hidden="true">
                <Icon icon={Activity} size={18} />
              </span>
              <span class="status-brand-text">
                <span class="status-brand-name">{site.siteName}</span>
                {tagline ? <span class="status-brand-tagline">{tagline}</span> : null}
              </span>
            </a>

            <div class="status-topbar-right">
              {site.navItems.length > 0 ? (
                <nav class="status-nav" aria-label="Primary">
                  {site.navItems.map((item) => (
                    <a
                      href={item.href}
                      class="status-nav-link"
                      aria-current={render.pathname === item.href ? "page" : undefined}
                    >
                      {item.label}
                    </a>
                  ))}
                </nav>
              ) : null}

              {headerActions}

              {site.localeLinks.length > 1 ? (
                <nav class="status-locale-group" aria-label="Language">
                  {site.localeLinks.map((link) => (
                    <a
                      href={link.href}
                      class={
                        link.locale === site.locale
                          ? "status-locale-btn is-active"
                          : "status-locale-btn"
                      }
                    >
                      {LOCALE_LABELS[link.locale] ?? link.locale}
                    </a>
                  ))}
                </nav>
              ) : null}

              <div class="status-mode-switch">
                <button
                  type="button"
                  class="status-mode-btn"
                  data-status-mode="auto"
                  title={labels.autoMode}
                  aria-label={labels.autoMode}
                >
                  <Icon icon={Monitor} size={14} />
                </button>
                <button
                  type="button"
                  class="status-mode-btn"
                  data-status-mode="light"
                  title={labels.lightMode}
                  aria-label={labels.lightMode}
                >
                  <Icon icon={Sun} size={14} />
                </button>
                <button
                  type="button"
                  class="status-mode-btn"
                  data-status-mode="dark"
                  title={labels.darkMode}
                  aria-label={labels.darkMode}
                >
                  <Icon icon={Moon} size={14} />
                </button>
              </div>
            </div>
          </div>
        </header>

        <main id="main" class="status-main" tabindex={-1}>
          {children}
        </main>

        <footer class="status-footer">
          <div class="status-footer-inner">
            <span>{customFooter || labels.poweredBy}</span>
          </div>
        </footer>

        <InlineScript code={BODY_THEME_SCRIPT} />
        {render.bodyEndAssets}
        {render.bodyEndExtra}
      </body>
    </html>
  );
}

export function StatusNotFound({
  model,
  slots,
  render,
}: ThemePageProps<NotFoundPageViewModel>): SsrNode {
  const { site } = model;
  return (
    <StatusLayout
      site={site}
      render={render}
      headerActions={slots.headerActions}
      title={site.t("entry.notFoundTitle")}
    >
      <div class="status-notfound">
        <Column gap={3} align="center">
          <div class="status-notfound-code">404</div>
          <Text as="h1" size="xl" weight="bold">
            {site.t("entry.notFoundTitle")}
          </Text>
          <Text as="p" size="sm" tone="muted">
            {site.t("entry.notFoundDesc")}
          </Text>
          <a
            href={buildLocalizedPath("/", site.locale, site.defaultLocale)}
            class="status-pill-btn"
          >
            {site.t("entry.backHome")}
          </a>
        </Column>
      </div>
    </StatusLayout>
  );
}

function StatusFallbackPage({
  model,
  slots,
  render,
}: ThemePageProps<{ site: ThemeLayoutProps["site"] }>): SsrNode {
  return (
    <StatusNotFound
      model={{ site: model.site, path: render.pathname }}
      slots={slots}
      render={render}
    />
  );
}

export const themeStatus = defineTheme({
  ...themeStatusMeta,
  assets: {
    stylesheets: ["status"],
  },
  Layout: StatusLayout,
  pages: {
    Home: StatusFallbackPage,
    Entry: StatusFallbackPage,
    Archive: StatusFallbackPage,
    NotFound: StatusNotFound,
  },
});

export { themeStatusMeta, themeStatusSettingsSchema };
export default themeStatus;
