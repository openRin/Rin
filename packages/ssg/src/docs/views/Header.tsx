/** @jsxImportSource @openrin/theme-sdk */
import { Icon, Row, Text } from "@openrin/theme-sdk";
import { ChevronDown, GitBranch, Globe, Layers, Menu, Moon, Search, Sun } from "lucide";
import { routeToHref, withBase } from "../../paths.ts";
import type { DocsNavItem, SwitchOption } from "../types.ts";

export interface HeaderProps {
  title: string;
  logoHref?: string;
  homeHref: string;
  base: string;
  currentRoute: string;
  nav: DocsNavItem[];
  versions: SwitchOption[];
  locales: SwitchOption[];
  githubUrl?: string;
  showMenuButton?: boolean;
  isZh: boolean;
}

export function Header(props: HeaderProps) {
  const activeVersion = props.versions.find((v) => v.active) ?? props.versions[0];
  const activeLocale = props.locales.find((l) => l.active) ?? props.locales[0];

  return (
    <header class="rin-docs-header">
      <div class="rin-docs-header-inner">
        <Row gap={3} align="center">
          {props.showMenuButton ? (
            <button
              type="button"
              class="rin-icon-btn rin-mobile-only"
              data-rin-menu-toggle="true"
              aria-expanded="false"
              aria-label={props.isZh ? "打开导航菜单" : "Toggle navigation"}
            >
              <Icon icon={Menu} size={18} />
            </button>
          ) : null}

          <a href={props.homeHref} class="rin-docs-brand">
            {props.logoHref ? (
              <img src={props.logoHref} alt={props.title} class="rin-docs-logo" />
            ) : null}
            <Text as="span" weight="bold" size="md">
              {props.title}
            </Text>
          </a>

          <nav class="rin-docs-nav" aria-label={props.isZh ? "主导航" : "Main navigation"}>
            {props.nav.map((item) => {
              const href = item.link.startsWith("http")
                ? item.link
                : routeToHref(props.base, item.link, true);
              const isActive = item.activeMatch
                ? props.currentRoute.includes(item.activeMatch)
                : props.currentRoute === item.link;
              return (
                <a href={href} class={isActive ? "rin-nav-link is-active" : "rin-nav-link"}>
                  {item.text}
                </a>
              );
            })}
          </nav>
        </Row>

        <Row gap={2} align="center">
          <button
            type="button"
            class="rin-search-trigger"
            data-rin-search-trigger="true"
            aria-label={props.isZh ? "搜索文档" : "Search docs"}
          >
            <Icon icon={Search} size={14} />
            <span class="rin-search-label">{props.isZh ? "搜索" : "Search"}</span>
            <kbd class="rin-kbd">⌘K</kbd>
          </button>

          {props.versions.length > 1 && activeVersion ? (
            <div class="rin-dropdown" data-rin-dropdown="true" data-open="false">
              <button
                type="button"
                class="rin-dropdown-trigger"
                data-rin-dropdown-trigger="true"
                aria-expanded="false"
              >
                <Icon icon={Layers} size={14} />
                <span>{activeVersion.id}</span>
                <Icon icon={ChevronDown} size={13} />
              </button>
              <div class="rin-dropdown-menu" role="menu">
                {props.versions.map((v) => (
                  <a
                    href={v.href}
                    class={v.active ? "rin-dropdown-item is-active" : "rin-dropdown-item"}
                    role="menuitem"
                  >
                    {v.label}
                  </a>
                ))}
              </div>
            </div>
          ) : null}

          {props.locales.length > 1 && activeLocale ? (
            <div class="rin-dropdown" data-rin-dropdown="true" data-open="false">
              <button
                type="button"
                class="rin-dropdown-trigger"
                data-rin-dropdown-trigger="true"
                aria-expanded="false"
              >
                <Icon icon={Globe} size={14} />
                <span class="rin-hide-xs">{activeLocale.label}</span>
                <Icon icon={ChevronDown} size={13} />
              </button>
              <div class="rin-dropdown-menu" role="menu">
                {props.locales.map((l) => (
                  <a
                    href={l.href}
                    class={l.active ? "rin-dropdown-item is-active" : "rin-dropdown-item"}
                    role="menuitem"
                  >
                    {l.label}
                  </a>
                ))}
              </div>
            </div>
          ) : null}

          <button
            type="button"
            class="rin-icon-btn rin-theme-btn"
            data-rin-theme-toggle="true"
            aria-label={props.isZh ? "切换深色/浅色模式" : "Toggle color theme"}
          >
            <span class="rin-icon-sun">
              <Icon icon={Sun} size={16} />
            </span>
            <span class="rin-icon-moon">
              <Icon icon={Moon} size={16} />
            </span>
          </button>

          {props.githubUrl ? (
            <a
              href={withBase(props.base, props.githubUrl)}
              target="_blank"
              rel="noopener noreferrer"
              class="rin-icon-btn"
              aria-label="GitHub"
            >
              <Icon icon={GitBranch} size={16} />
            </a>
          ) : null}
        </Row>
      </div>
    </header>
  );
}
