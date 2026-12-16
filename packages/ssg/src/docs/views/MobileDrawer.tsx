/** @jsxImportSource @openrin/theme-sdk */
import { Column, Icon, type IconNode, Row, Text } from "@openrin/theme-sdk";
import { Moon, Sun, X } from "lucide";
import { routeToHref, withBase } from "../../paths.ts";
import type { DocsNavItem, ResolvedSidebarGroup, SwitchOption } from "../types.ts";

export interface MobileDrawerProps {
  title: string;
  base: string;
  currentSlug?: string;
  nav: DocsNavItem[];
  sidebar?: ResolvedSidebarGroup[];
  versions: SwitchOption[];
  locales: SwitchOption[];
  githubUrl?: string;
  githubIcon: IconNode;
  isZh: boolean;
}

export function MobileDrawer(props: MobileDrawerProps) {
  return (
    <>
      <div class="rin-mobile-backdrop" data-rin-mobile-backdrop="true" data-open="false" />
      <aside
        class="rin-mobile-drawer"
        data-rin-mobile-drawer="true"
        data-open="false"
        aria-label={props.isZh ? "移动端导航" : "Mobile navigation"}
      >
        <Row justify="between" align="center" class="rin-mobile-drawer-head">
          <Text as="span" weight="bold" size="md">
            {props.title}
          </Text>
          <button
            type="button"
            class="rin-icon-btn rin-mobile-close"
            data-rin-mobile-close="true"
            aria-label={props.isZh ? "关闭菜单" : "Close menu"}
          >
            <Icon icon={X} size={17} />
          </button>
        </Row>

        <Column gap={4}>
          {props.versions.length > 1 || props.locales.length > 1 ? (
            <Column gap={2}>
              {props.versions.length > 1 ? (
                <div class="rin-mobile-switch-row">
                  {props.versions.map((v) => (
                    <a
                      href={v.href}
                      class={
                        v.active ? "rin-mobile-switch-pill is-active" : "rin-mobile-switch-pill"
                      }
                    >
                      {v.label}
                    </a>
                  ))}
                </div>
              ) : null}

              {props.locales.length > 1 ? (
                <div class="rin-mobile-switch-row">
                  {props.locales.map((l) => (
                    <a
                      href={l.href}
                      class={
                        l.active ? "rin-mobile-switch-pill is-active" : "rin-mobile-switch-pill"
                      }
                    >
                      {l.label}
                    </a>
                  ))}
                </div>
              ) : null}
            </Column>
          ) : null}

          {props.sidebar && props.sidebar.length > 0 ? (
            <Column gap={4}>
              {props.sidebar.map((group) => (
                <div class="rin-sidebar-group">
                  <div class="rin-sidebar-group-title">{group.text}</div>
                  <ul class="rin-sidebar-list">
                    {group.items.map((item) => {
                      const active = item.slug === props.currentSlug;
                      return (
                        <li>
                          <a
                            href={item.href}
                            class={active ? "rin-sidebar-link is-active" : "rin-sidebar-link"}
                            aria-current={active ? "page" : undefined}
                          >
                            {item.text}
                          </a>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </Column>
          ) : props.nav.length > 0 ? (
            <Column gap={1} as="nav" aria-label={props.isZh ? "主导航" : "Main navigation"}>
              {props.nav.map((item) => {
                const href = item.link.startsWith("http")
                  ? item.link
                  : routeToHref(props.base, item.link, true);
                return (
                  <a href={href} class="rin-sidebar-link">
                    {item.text}
                  </a>
                );
              })}
            </Column>
          ) : null}

          <Row gap={2} align="center" class="rin-mobile-drawer-foot">
            <button
              type="button"
              class="rin-mobile-action-pill rin-theme-btn"
              data-rin-theme-toggle="true"
            >
              <span class="rin-icon-sun">
                <Icon icon={Sun} size={15} />
              </span>
              <span class="rin-icon-moon">
                <Icon icon={Moon} size={15} />
              </span>
              <span>{props.isZh ? "切换主题" : "Theme"}</span>
            </button>

            {props.githubUrl ? (
              <a
                href={withBase(props.base, props.githubUrl)}
                target="_blank"
                rel="noopener noreferrer"
                class="rin-mobile-action-pill"
              >
                <Icon icon={props.githubIcon} size={15} />
                <span>GitHub</span>
              </a>
            ) : null}
          </Row>
        </Column>
      </aside>
    </>
  );
}
