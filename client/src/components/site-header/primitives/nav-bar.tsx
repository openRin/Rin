import { useContext } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation } from "wouter";
import { ClientConfigContext } from "../../../state/config";
import { NAV_ITEMS_CONFIG_KEY, isExternalHref, resolveNavItems, type NavItemConfig } from "../nav-items";

interface NavEntry {
  key: string;
  title: string;
  href: string;
  /** Custom links match the current path exactly; built-ins keep prefix matching. */
  exact: boolean;
}

function buildDefaultEntries(t: ReturnType<typeof useTranslation>["t"]): NavEntry[] {
  return [
    { key: "article", title: t("article.title"), href: "/", exact: false },
    { key: "timeline", title: t("timeline"), href: "/timeline", exact: true },
    { key: "moments", title: t("moments.title"), href: "/moments", exact: true },
    { key: "hashtags", title: t("hashtags"), href: "/hashtags", exact: true },
    { key: "friends", title: t("friends.title"), href: "/friends", exact: true },
    { key: "about", title: t("about.title"), href: "/about", exact: true },
  ];
}

/**
 * The admin "导航栏管理" page can override the built-in entries by storing a
 * JSON list under `header.nav_items`. An empty/invalid list falls back to the
 * defaults so the header never renders blank.
 */
export function useNavEntries(): NavEntry[] {
  const { t } = useTranslation();
  const config = useContext(ClientConfigContext);
  const custom = resolveNavItems(config.get<unknown>(NAV_ITEMS_CONFIG_KEY));

  if (custom.length === 0) return buildDefaultEntries(t);

  return custom.map((item: NavItemConfig, index) => ({
    key: `${index}-${item.href}`,
    title: item.title,
    href: item.href,
    exact: isExternalHref(item.href) || !item.href.startsWith("/"),
  }));
}

export function NavBar({
  menu,
  onClick,
  itemClassName = "",
}: {
  menu: boolean;
  onClick?: () => void;
  itemClassName?: string;
}) {
  const [location] = useLocation();
  const entries = useNavEntries();

  return (
    <>
      {entries.map((entry) => (
        <NavItem
          key={entry.key}
          menu={menu}
          onClick={onClick}
          itemClassName={itemClassName}
          title={entry.title}
          href={entry.href}
          selected={isSelected(location, entry)}
        />
      ))}
    </>
  );
}

function isSelected(location: string, entry: NavEntry): boolean {
  if (isExternalHref(entry.href)) return false;
  if (entry.key === "article") return location === "/" || location.startsWith("/feed");
  return entry.exact ? location === entry.href : location.startsWith(entry.href);
}

function NavItem({
  menu,
  title,
  selected,
  href,
  when = true,
  onClick,
  itemClassName = "",
}: {
  title: string;
  selected: boolean;
  href: string;
  menu?: boolean;
  when?: boolean;
  onClick?: () => void;
  itemClassName?: string;
}) {
  if (!when) return null;

  const className = `${menu ? "" : "hidden"} md:block cursor-pointer hover:text-theme duration-300 px-2 py-4 md:p-4 text-sm ${
    selected ? "text-theme" : "dark:text-white"
  } ${itemClassName}`;

  // Absolute URLs must leave the SPA, so they cannot go through wouter's Link.
  if (isExternalHref(href)) {
    return (
      <a href={href} target="_blank" rel="noreferrer noopener" className={className}>
        {title}
      </a>
    );
  }

  return (
    <Link
      href={href}
      className={className}
      state={{ animate: true }}
      onClick={onClick}
    >
      {title}
    </Link>
  );
}
