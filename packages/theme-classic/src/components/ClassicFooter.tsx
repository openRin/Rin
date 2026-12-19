import { buildLocalizedPath } from "@openrin/i18n/routing";
import type { SsrNode } from "@openrin/jsx";
import { RawHtml } from "@openrin/jsx";
import type { ThemeSiteViewModel } from "@openrin/theme-sdk";
import { Icon, Row } from "@openrin/ui/ssr";
import { Monitor, Moon, Sun } from "lucide";
import type { ClassicLabels } from "../labels.ts";

interface Props {
  site: ThemeSiteViewModel;
  labels: ClassicLabels;
  footerExtra?: SsrNode;
}

export function ClassicFooter({ site, labels, footerExtra }: Props) {
  const currentYear = String(new Date().getFullYear());
  const rssHref = buildLocalizedPath("/rss.xml", site.locale, site.defaultLocale);
  const atomHref = buildLocalizedPath("/atom.xml", site.locale, site.defaultLocale);
  const jsonFeedHref = buildLocalizedPath("/feed.json", site.locale, site.defaultLocale);
  const showAdminLink = site.embeddedAdminEnabled && site.themeSettings.showAdminEntry !== false;
  const rawVersion = site.appVersion?.trim() ?? "";
  const versionLabel = rawVersion
    ? rawVersion.startsWith("v")
      ? rawVersion
      : `v${rawVersion}`
    : "";

  return (
    <footer class="classic-footer classic-show">
      {site.footerHtml ? (
        <div class="classic-footer-custom">
          <RawHtml html={site.footerHtml} />
        </div>
      ) : null}

      {footerExtra ? <div class="rin-slot-footer-extra">{footerExtra}</div> : null}

      <Row gap={2} align="center" justify="center" wrap>
        <span data-classic-secret-admin={site.embeddedAdminEnabled ? "/admin/" : undefined}>
          © {currentYear} {site.siteName} · Powered by{" "}
          <a href="https://github.com/openRin/Rin" target="_blank" rel="noopener noreferrer">
            Rin
          </a>
          {versionLabel ? <span class="classic-footer-version"> {versionLabel}</span> : null}
        </span>
        <span aria-hidden="true">|</span>
        <details class="classic-rss-popover">
          <summary class="classic-rss-trigger">RSS</summary>
          <div class="classic-rss-card">
            <p class="classic-rss-title">{labels.rssHeading}</p>
            <Row gap={2} align="center">
              <a href={rssHref}>RSS</a>
              <span aria-hidden="true">|</span>
              <a href={atomHref}>Atom</a>
              <span aria-hidden="true">|</span>
              <a href={jsonFeedHref}>JSON</a>
            </Row>
          </div>
        </details>
        {showAdminLink ? (
          <>
            <span aria-hidden="true">|</span>
            <a href="/admin/">{site.t("nav.admin")}</a>
          </>
        ) : null}
      </Row>

      <fieldset class="classic-mode-switch" aria-label={labels.appearanceGroup}>
        <button
          type="button"
          data-classic-mode="light"
          aria-pressed="false"
          aria-label={labels.light}
          title={labels.light}
        >
          <Icon icon={Sun} size={15} />
        </button>
        <button
          type="button"
          data-classic-mode="auto"
          aria-pressed="true"
          aria-label={labels.system}
          title={labels.system}
        >
          <Icon icon={Monitor} size={15} />
        </button>
        <button
          type="button"
          data-classic-mode="dark"
          aria-pressed="false"
          aria-label={labels.dark}
          title={labels.dark}
        >
          <Icon icon={Moon} size={15} />
        </button>
      </fieldset>
    </footer>
  );
}
