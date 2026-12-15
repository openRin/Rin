import { buildLocalizedPath } from "@rin/i18n/routing";
import { cx, Icon, Row, type SsrNode, type ThemeSiteViewModel } from "@rin/theme-sdk";
import { Menu, Search, Settings } from "lucide";
import type { ClassicLabels } from "../labels.ts";

interface Props {
  site: ThemeSiteViewModel;
  labels: ClassicLabels;
  isCompact: boolean;
  children?: SsrNode;
}

export function ClassicHeader({ site, labels, isCompact, children }: Props) {
  const homeHref = buildLocalizedPath("/", site.locale, site.defaultLocale);
  const searchHref = buildLocalizedPath("/search", site.locale, site.defaultLocale);
  const primaryNavItems = site.navItems.filter((item) => item.href !== searchHref);

  return (
    <>
      {isCompact ? <div class="classic-header-glow" aria-hidden="true" /> : null}

      <header class={cx("classic-header", isCompact && "classic-compact-header")}>
        <div class={cx("classic-header-inner", isCompact && "is-compact")}>
          <div class={cx("classic-header-bar", !isCompact && "is-floating classic-shadow")}>
            <a href={homeHref} class="classic-brand">
              {site.siteAvatar ? (
                <img
                  src={site.siteAvatar}
                  alt={site.siteName}
                  class={cx("classic-brand-avatar", !isCompact && "is-floating")}
                />
              ) : null}
              <div class="classic-brand-text">
                <div class={cx("classic-brand-title", !isCompact && "is-floating")}>
                  {site.siteName}
                </div>
                {!isCompact && site.siteDescription ? (
                  <p class="classic-brand-desc">{site.siteDescription}</p>
                ) : null}
              </div>
            </a>

            {!isCompact ? (
              <nav class="classic-nav-pill classic-shadow" aria-label="Main navigation">
                {primaryNavItems.map((item) => (
                  <a
                    href={item.href}
                    aria-current={item.active ? "page" : undefined}
                    class="classic-nav-link"
                  >
                    {item.label}
                  </a>
                ))}
              </nav>
            ) : null}

            <Row gap={2} align="center" class="classic-header-right">
              {isCompact ? (
                <nav class="classic-nav-compact" aria-label="Main navigation">
                  {primaryNavItems.map((item) => (
                    <a
                      href={item.href}
                      aria-current={item.active ? "page" : undefined}
                      class="classic-nav-link"
                    >
                      {item.label}
                    </a>
                  ))}
                </nav>
              ) : null}

              {site.modules.search ? (
                <a
                  href={searchHref}
                  aria-label={site.t("nav.search")}
                  title={site.t("nav.search")}
                  class={cx("classic-circle-btn", isCompact && "is-compact")}
                >
                  <Icon icon={Search} size={16} />
                  <span class="sr-only">{site.t("nav.search")}</span>
                </a>
              ) : null}

              <div class="classic-header-actions">{children}</div>

              {site.embeddedAdminEnabled ? (
                <a
                  href="/admin/"
                  aria-label={site.t("nav.admin")}
                  title={site.t("nav.admin")}
                  class={cx("classic-circle-btn is-desktop-only", isCompact && "is-compact")}
                >
                  <Icon icon={Settings} size={16} />
                  <span class="sr-only">{site.t("nav.admin")}</span>
                </a>
              ) : null}

              <button
                type="button"
                data-classic-menu-toggle
                aria-expanded="false"
                aria-controls="classic-mobile-menu"
                aria-label={labels.menuOpen}
                data-open-label={labels.menuOpen}
                data-close-label={labels.menuClose}
                class={cx("classic-circle-btn is-mobile-only", isCompact && "is-compact")}
              >
                <Icon icon={Menu} size={16} />
              </button>
            </Row>
          </div>

          <nav
            id="classic-mobile-menu"
            class="classic-mobile-menu classic-shadow"
            aria-label="Mobile navigation"
          >
            {primaryNavItems.map((item) => (
              <a
                href={item.href}
                aria-current={item.active ? "page" : undefined}
                class="classic-mobile-link"
              >
                {item.label}
              </a>
            ))}
            {site.embeddedAdminEnabled ? (
              <a href="/admin/" class="classic-mobile-link">
                {site.t("nav.admin")}
              </a>
            ) : null}
          </nav>
        </div>
      </header>

      <div class={cx("classic-header-spacer", isCompact && "is-compact")} aria-hidden="true" />
    </>
  );
}
