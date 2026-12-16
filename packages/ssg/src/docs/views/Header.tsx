/** @jsxImportSource @openrin/theme-sdk */
import { Icon, type IconNode, Row, Text } from "@openrin/theme-sdk";
import { ChevronDown, Globe, Layers, Menu, Moon, Search, Sun } from "lucide";
import { routeToHref, withBase } from "../../paths.ts";
import type { DocsNavItem, ResolvedSidebarGroup, SwitchOption } from "../types.ts";
import { Kbd } from "./Kbd.tsx";
import { MobileDrawer } from "./MobileDrawer.tsx";

const GITHUB_ICON: IconNode = [
  [
    "path",
    {
      d: "M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4",
    },
  ],
  ["path", { d: "M9 18c-4.51 2-5-2-7-2" }],
];

export interface HeaderProps {
  title: string;
  logoHref?: string;
  homeHref: string;
  base: string;
  currentRoute: string;
  currentSlug?: string;
  nav: DocsNavItem[];
  sidebar?: ResolvedSidebarGroup[];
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
    <>
      <div class="rin-docs-glow" aria-hidden="true" />
      <header class="rin-docs-header">
        <div class="rin-docs-header-inner">
          <Row gap={2} align="center" class="rin-docs-header-left">
            <a href={props.homeHref} class="rin-docs-brand">
              {props.logoHref ? (
                <img src={props.logoHref} alt={props.title} class="rin-docs-logo" />
              ) : null}
              <Text as="span" weight="bold" size="lg" class="rin-docs-brand-title">
                {props.title}
              </Text>
            </a>
          </Row>

          {props.nav.length > 0 ? (
            <nav class="rin-docs-nav-pill" aria-label={props.isZh ? "主导航" : "Main navigation"}>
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
          ) : (
            <div class="rin-docs-nav-spacer" />
          )}

          <Row gap={2} align="center" class="rin-docs-controls">
            <button
              type="button"
              class="rin-search-trigger"
              data-rin-search-trigger="true"
              aria-label={props.isZh ? "搜索文档" : "Search docs"}
            >
              <Icon icon={Search} size={15} />
              <span class="rin-search-label">{props.isZh ? "搜索" : "Search"}</span>
              <Kbd keys={["cmd", "K"]} class="rin-hide-sm" />
            </button>

            {props.versions.length > 1 && activeVersion ? (
              <div class="rin-dropdown rin-desktop-only" data-rin-dropdown="true" data-open="false">
                <button
                  type="button"
                  class="rin-dropdown-trigger"
                  data-rin-dropdown-trigger="true"
                  aria-expanded="false"
                >
                  <Icon icon={Layers} size={14} />
                  <span>{activeVersion.label}</span>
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
              <div class="rin-dropdown rin-desktop-only" data-rin-dropdown="true" data-open="false">
                <button
                  type="button"
                  class="rin-dropdown-trigger"
                  data-rin-dropdown-trigger="true"
                  aria-expanded="false"
                >
                  <Icon icon={Globe} size={14} />
                  <span>{activeLocale.label}</span>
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
              class="rin-icon-btn rin-theme-btn rin-desktop-only"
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
                class="rin-icon-btn rin-desktop-only"
                aria-label="GitHub"
              >
                <Icon icon={GITHUB_ICON} size={16} />
              </a>
            ) : null}

            <button
              type="button"
              class="rin-icon-btn rin-mobile-only"
              data-rin-menu-toggle="true"
              aria-expanded="false"
              aria-label={props.isZh ? "打开导航菜单" : "Open menu"}
            >
              <Icon icon={Menu} size={17} />
            </button>
          </Row>
        </div>
      </header>

      <MobileDrawer
        title={props.title}
        base={props.base}
        currentSlug={props.currentSlug}
        nav={props.nav}
        sidebar={props.sidebar}
        versions={props.versions}
        locales={props.locales}
        githubUrl={props.githubUrl}
        githubIcon={GITHUB_ICON}
        isZh={props.isZh}
      />
    </>
  );
}
