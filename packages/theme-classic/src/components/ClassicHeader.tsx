import { buildLocalizedPath } from "@openrin/i18n/routing";
import { cx, type SsrNode } from "@openrin/jsx";
import type { ThemeSiteViewModel } from "@openrin/theme-sdk";
import { Icon, Row } from "@openrin/ui/ssr";
import { ChevronDown, Menu, Search, Settings } from "lucide";
import type { ClassicLabels } from "../labels.ts";
import { ClassicNav, type ExtendedNavItem, isNavGroupActive, NavIcon } from "./ClassicNav.tsx";

interface Props {
  site: ThemeSiteViewModel;
  labels: ClassicLabels;
  isCompact: boolean;
  behavior: "fixed" | "static" | "reveal";
  children?: SsrNode;
}

type SiteWithAvatarVariants = ThemeSiteViewModel & {
  siteAvatarVariants?: { sm?: string; md?: string };
};

function Brand({
  site,
  homeHref,
  compact = false,
  mobileCompact = false,
  showDescription = true,
}: {
  site: ThemeSiteViewModel;
  homeHref: string;
  compact?: boolean;
  mobileCompact?: boolean;
  showDescription?: boolean;
}) {
  const isSvgLogo = Boolean(site.siteAvatar) && /\.svg(?:$|[?#])/i.test(site.siteAvatar);
  const invertSvg = isSvgLogo && site.themeSettings.invertSvgLogoInDark !== false;
  const variants = isSvgLogo ? undefined : (site as SiteWithAvatarVariants).siteAvatarVariants;
  const sm = variants?.sm?.trim() || "";
  const md = variants?.md?.trim() || "";
  const avatarSrc = sm || site.siteAvatar;
  const avatarSrcset = !isSvgLogo && sm && md ? `${sm} 1x, ${md} 2x` : undefined;
  return (
    <a href={homeHref} class="classic-brand">
      {site.siteAvatar ? (
        <img
          src={avatarSrc}
          srcset={avatarSrcset}
          alt={site.siteName}
          width="32"
          height="32"
          loading="eager"
          decoding="async"
          class={cx(
            "classic-brand-avatar",
            compact && "is-compact",
            mobileCompact && "is-mobile-compact",
            invertSvg && "is-svg-invert",
          )}
        />
      ) : null}
      <div class="classic-brand-text">
        <span class={cx("classic-brand-title", (compact || mobileCompact) && "is-compact")}>
          {site.siteName}
        </span>
        {showDescription && site.siteDescription ? (
          <span class="classic-brand-desc">{site.siteDescription}</span>
        ) : null}
      </div>
    </a>
  );
}

function HeaderControls({
  site,
  searchHref,
  plain = false,
  children,
}: {
  site: ThemeSiteViewModel;
  searchHref: string;
  plain?: boolean;
  children?: SsrNode;
}) {
  const showAdminLink = site.embeddedAdminEnabled && site.themeSettings.showAdminEntry !== false;
  return (
    <Row gap={2} align="center">
      {site.modules.search ? (
        <a
          href={searchHref}
          aria-label={site.t("nav.search")}
          title={site.t("nav.search")}
          class={cx("classic-circle-btn", plain && "is-plain")}
        >
          <Icon icon={Search} size={16} />
          <span class="sr-only">{site.t("nav.search")}</span>
        </a>
      ) : null}

      <div class="classic-header-actions">{children}</div>

      {showAdminLink ? (
        <a
          href="/admin/"
          aria-label={site.t("nav.admin")}
          title={site.t("nav.admin")}
          class={cx("classic-circle-btn", plain && "is-plain")}
        >
          <Icon icon={Settings} size={16} />
          <span class="sr-only">{site.t("nav.admin")}</span>
        </a>
      ) : null}
    </Row>
  );
}

function MobileDropdown({
  site,
  labels,
  menuId,
  primaryNavItems,
  searchHref,
  plain = false,
  children,
}: {
  site: ThemeSiteViewModel;
  labels: ClassicLabels;
  menuId: string;
  primaryNavItems: readonly ExtendedNavItem[];
  searchHref: string;
  plain?: boolean;
  children?: SsrNode;
}) {
  return (
    <div class="classic-mobile-menu-wrap">
      <button
        type="button"
        data-classic-menu-toggle=""
        aria-expanded="false"
        aria-controls={menuId}
        aria-label={labels.menuOpen}
        data-open-label={labels.menuOpen}
        data-close-label={labels.menuClose}
        class={cx("classic-circle-btn", plain && "is-plain")}
      >
        <Icon icon={Menu} size={16} />
      </button>

      <section
        id={menuId}
        class="classic-mobile-menu classic-shadow"
        aria-label="Mobile navigation"
      >
        <Row justify="end">
          <HeaderControls site={site} searchHref={searchHref} plain={plain}>
            {children}
          </HeaderControls>
        </Row>
        {primaryNavItems.map((item) =>
          item.children && item.children.length > 0 ? (
            <details class="classic-mobile-group" open={isNavGroupActive(item) ? true : undefined}>
              <summary
                class={cx(
                  "classic-mobile-link classic-mobile-group-summary",
                  isNavGroupActive(item) && "is-active",
                )}
              >
                <NavIcon item={item} />
                <span class="classic-mobile-group-label">{item.label}</span>
                <Icon icon={ChevronDown} size={14} class="classic-mobile-group-chevron" />
              </summary>
              <div class="classic-mobile-group-children">
                {item.children.map((child) => (
                  <a
                    href={child.href}
                    target={child.external ? "_blank" : undefined}
                    rel={child.external ? "noopener noreferrer" : undefined}
                    aria-current={child.active ? "page" : undefined}
                    title={child.tooltip}
                    class="classic-mobile-link is-nested"
                  >
                    <NavIcon item={child} />
                    <span>{child.label}</span>
                  </a>
                ))}
              </div>
            </details>
          ) : (
            <a
              href={item.href}
              target={item.external ? "_blank" : undefined}
              rel={item.external ? "noopener noreferrer" : undefined}
              aria-current={item.active ? "page" : undefined}
              title={item.tooltip}
              class="classic-mobile-link"
            >
              <NavIcon item={item} />
              <span>{item.label}</span>
            </a>
          ),
        )}
      </section>
    </div>
  );
}

export function ClassicHeader({ site, labels, isCompact, behavior, children }: Props) {
  const homeHref = buildLocalizedPath("/", site.locale, site.defaultLocale);
  const searchHref = buildLocalizedPath("/search", site.locale, site.defaultLocale);
  const primaryNavItems: ExtendedNavItem[] = site.navItems.filter(
    (item) => item.href !== searchHref,
  );
  const showCompactDesc = site.themeSettings.showCompactDescription === true;

  return (
    <>
      {isCompact ? <div class="classic-header-glow" aria-hidden="true" /> : null}

      <header class="classic-header" data-behavior={behavior}>
        {isCompact ? (
          <>
            <div class="classic-compact-mobile">
              <Brand site={site} homeHref={homeHref} mobileCompact showDescription={false} />
              <MobileDropdown
                site={site}
                labels={labels}
                menuId="classic-compact-mobile-menu"
                primaryNavItems={primaryNavItems}
                searchHref={searchHref}
                plain
              >
                {children}
              </MobileDropdown>
            </div>

            <div class="classic-compact-desktop">
              <Brand site={site} homeHref={homeHref} compact showDescription={showCompactDesc} />
              <Row gap={3} align="center" class="classic-header-right">
                <ClassicNav items={primaryNavItems} labels={labels} variant="compact" />
                <HeaderControls site={site} searchHref={searchHref} plain>
                  {children}
                </HeaderControls>
              </Row>
            </div>
          </>
        ) : (
          <div class="classic-header-pad">
            <div class="classic-mobile-bar classic-shadow">
              <Brand site={site} homeHref={homeHref} compact showDescription={false} />
              <MobileDropdown
                site={site}
                labels={labels}
                menuId="classic-floating-mobile-menu"
                primaryNavItems={primaryNavItems}
                searchHref={searchHref}
                plain
              >
                {children}
              </MobileDropdown>
            </div>

            <div class="classic-desktop-bar">
              <Brand site={site} homeHref={homeHref} />

              <ClassicNav items={primaryNavItems} labels={labels} variant="pill" />

              <div class="classic-header-right">
                <HeaderControls site={site} searchHref={searchHref}>
                  {children}
                </HeaderControls>
              </div>
            </div>
          </div>
        )}
      </header>

      <div class="classic-header-spacer" data-behavior={behavior} aria-hidden="true" />
    </>
  );
}
