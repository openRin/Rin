import { cx, RawHtml } from "@openrin/jsx";
import type { ThemeNavItem } from "@openrin/theme-sdk";
import { Icon } from "@openrin/ui/ssr";
import { ChevronDown } from "lucide";
import type { ClassicLabels } from "../labels.ts";

export type ExtendedNavItem = ThemeNavItem & {
  readonly folded?: boolean;
  readonly children?: readonly ThemeNavItem[];
};

export function resolveNavIcon(item: ThemeNavItem): { svg?: string; url?: string } {
  if (item.active && (item.activeIconSvg || item.activeIconUrl)) {
    return { svg: item.activeIconSvg, url: item.activeIconUrl };
  }
  return { svg: item.iconSvg, url: item.iconUrl };
}

export function isNavGroupActive(item: ExtendedNavItem): boolean {
  return Boolean(item.active || item.children?.some((child) => child.active));
}

function isItemIconOnly(item: ThemeNavItem): boolean {
  const icon = resolveNavIcon(item);
  return Boolean(item.iconOnly && (icon.svg || icon.url));
}

export function NavIcon({ item }: { item: ThemeNavItem }) {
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

function DesktopNavLink({
  item,
  inMenu = false,
  topLevel = false,
}: {
  item: ThemeNavItem;
  inMenu?: boolean;
  topLevel?: boolean;
}) {
  const isIconOnly = isItemIconOnly(item);
  const tooltip = item.tooltip?.trim() || (isIconOnly ? item.label : undefined);
  return (
    <a
      href={item.href}
      target={item.external ? "_blank" : undefined}
      rel={item.external ? "noopener noreferrer" : undefined}
      aria-current={item.active ? "page" : undefined}
      aria-label={isIconOnly ? item.label : undefined}
      title={tooltip}
      data-rin-tooltip={inMenu ? undefined : tooltip}
      data-rin-menu-tooltip={inMenu ? tooltip : undefined}
      data-rin-nav-item={topLevel ? "" : undefined}
      class={cx(
        inMenu ? "classic-nav-menu-link" : "classic-nav-link",
        isIconOnly && "is-icon-only",
      )}
    >
      <NavIcon item={item} />
      {isIconOnly ? <span class="rin-nav-label-sr">{item.label}</span> : item.label}
    </a>
  );
}

function DesktopNavGroup({ item, panelId }: { item: ExtendedNavItem; panelId: string }) {
  const children = item.children ?? [];
  const isIconOnly = isItemIconOnly(item);
  const tooltip = item.tooltip?.trim() || (isIconOnly ? item.label : undefined);
  const allChildrenIconOnly = children.length > 0 && children.every(isItemIconOnly);
  const active = isNavGroupActive(item);
  return (
    <div class="classic-nav-dropdown" data-rin-nav-item="" data-rin-nav-group="">
      <button
        type="button"
        class={cx("classic-nav-link classic-nav-group-btn", isIconOnly && "is-icon-only")}
        aria-expanded="false"
        aria-controls={panelId}
        aria-label={isIconOnly ? item.label : undefined}
        title={tooltip}
        data-rin-tooltip={tooltip}
        data-active={active ? "true" : undefined}
      >
        <NavIcon item={item} />
        {isIconOnly ? <span class="rin-nav-label-sr">{item.label}</span> : item.label}
        <Icon icon={ChevronDown} size={13} class="classic-nav-chevron" />
      </button>
      <div
        id={panelId}
        class={cx("classic-nav-menu classic-shadow", allChildrenIconOnly && "is-icon-only-menu")}
        hidden
      >
        {children.map((child) => (
          <DesktopNavLink item={child} inMenu />
        ))}
      </div>
    </div>
  );
}

export function ClassicNav({
  items,
  labels,
  variant,
}: {
  items: readonly ExtendedNavItem[];
  labels: ClassicLabels;
  variant: "pill" | "compact";
}) {
  const pinnedItems = items.filter((item) => !item.folded);
  const foldedItems = items.filter((item) => Boolean(item.folded));
  const hasFoldedActive = foldedItems.some((item) => isNavGroupActive(item));
  const navClass = variant === "pill" ? "classic-nav-pill classic-shadow" : "classic-nav-compact";
  const morePanelId = `classic-nav-${variant}-more`;

  return (
    <nav
      class={navClass}
      aria-label="Main navigation"
      data-rin-nav-overflow=""
      data-nav-variant={variant}
    >
      {pinnedItems.map((item, idx) =>
        item.children && item.children.length > 0 ? (
          <DesktopNavGroup item={item} panelId={`classic-nav-${variant}-group-${idx}`} />
        ) : (
          <DesktopNavLink item={item} topLevel />
        ),
      )}

      <div
        class="classic-nav-dropdown classic-nav-more"
        data-rin-nav-more=""
        hidden={foldedItems.length === 0 ? true : undefined}
      >
        <button
          type="button"
          class="classic-nav-link classic-nav-more-btn"
          aria-expanded="false"
          aria-controls={morePanelId}
          data-has-active={hasFoldedActive ? "true" : undefined}
        >
          {labels.navMore}
          <Icon icon={ChevronDown} size={13} class="classic-nav-chevron" />
        </button>
        <div id={morePanelId} class="classic-nav-menu classic-shadow is-align-end" hidden>
          <div class="classic-nav-auto-slot" data-rin-nav-auto-slot="" />
          {foldedItems.length > 0 ? (
            <div class="classic-nav-folded-slot">
              {foldedItems.map((item) =>
                item.children && item.children.length > 0 ? (
                  <div class="classic-nav-menu-group">
                    <div class="classic-nav-menu-heading">{item.label}</div>
                    {item.children.map((child) => (
                      <DesktopNavLink item={child} inMenu />
                    ))}
                  </div>
                ) : (
                  <DesktopNavLink item={item} inMenu />
                ),
              )}
            </div>
          ) : null}
        </div>
      </div>
    </nav>
  );
}
