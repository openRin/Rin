import { buildLocalizedPath } from "@openrin/i18n/routing";
import { cx, RawHtml, type SsrNode } from "@openrin/jsx";
import type { ThemeNavItem, ThemeSiteViewModel } from "@openrin/theme-sdk";
import { Icon, Row } from "@openrin/ui/ssr";
import { Menu, Search, Settings } from "lucide";
import type { ClassicLabels } from "../labels.ts";

function resolveNavIcon(item: ThemeNavItem): { svg?: string; url?: string } {
  if (item.active && (item.activeIconSvg || item.activeIconUrl)) {
    return { svg: item.activeIconSvg, url: item.activeIconUrl };
  }
  return { svg: item.iconSvg, url: item.iconUrl };
}

function NavIcon({ item }: { item: ThemeNavItem }) {
  const icon = resolveNavIcon(item);
  if (icon.svg) {
    return (
      <span class="rin-nav-icon" aria-hidden="true">
        <RawHtml html={icon.svg} />
      </span>
    );
  }
  if (icon.url) {
    return (
      <span class="rin-nav-icon" aria-hidden="true">
        <img src={icon.url} alt="" />
      </span>
    );
  }
  return null;
}

function DesktopNavLink({ item }: { item: ThemeNavItem }) {
  const icon = resolveNavIcon(item);
  const hasIcon = Boolean(icon.svg || icon.url);
  const isIconOnly = Boolean(item.iconOnly && hasIcon);
  return (
    <a
      href={item.href}
      target={item.external ? "_blank" : undefined}
      rel={item.external ? "noopener noreferrer" : undefined}
      aria-current={item.active ? "page" : undefined}
      aria-label={isIconOnly ? item.label : undefined}
      title={item.tooltip}
      data-rin-tooltip={item.tooltip}
      class={cx("classic-nav-link", isIconOnly && "is-icon-only")}
    >
      <NavIcon item={item} />
      {isIconOnly ? <span class="rin-nav-label-sr">{item.label}</span> : item.label}
    </a>
  );
}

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
  primaryNavItems: ThemeSiteViewModel["navItems"];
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

      <div class="classic-mobile-backdrop" data-classic-menu-backdrop={menuId} aria-hidden="true" />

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
        {primaryNavItems.map((item) => (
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
        ))}
      </section>
    </div>
  );
}

export function ClassicHeader({ site, labels, isCompact, behavior, children }: Props) {
  const homeHref = buildLocalizedPath("/", site.locale, site.defaultLocale);
  const searchHref = buildLocalizedPath("/search", site.locale, site.defaultLocale);
  const primaryNavItems = site.navItems.filter((item) => item.href !== searchHref);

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
              <Brand site={site} homeHref={homeHref} compact showDescription={false} />
              <Row gap={3} align="center" class="classic-header-right">
                <nav class="classic-nav-compact" aria-label="Main navigation">
                  {primaryNavItems.map((item) => (
                    <DesktopNavLink item={item} />
                  ))}
                </nav>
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

              <nav class="classic-nav-pill classic-shadow" aria-label="Main navigation">
                {primaryNavItems.map((item) => (
                  <DesktopNavLink item={item} />
                ))}
              </nav>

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
