import { buildLocalizedPath } from "@rin/i18n/routing";
import { cx, type SsrNode, type ThemeSiteViewModel } from "@rin/theme-sdk";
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
      {isCompact ? (
        <div
          class="pointer-events-none fixed inset-x-0 top-0 h-56 -z-10"
          style="background: linear-gradient(to bottom, rgb(var(--classic-theme-rgb) / 0.14), transparent);"
          aria-hidden="true"
        />
      ) : null}

      <header class={cx("fixed inset-x-0 top-0 z-40", isCompact && "classic-compact-header")}>
        <div
          class={cx(
            "mx-4 sm:mx-8 md:mx-12 lg:mx-16 xl:mx-24 2xl:mx-32",
            isCompact ? "py-2.5" : "pt-3 md:pt-4",
          )}
        >
          <div
            class={cx(
              "flex items-center justify-between gap-3",
              !isCompact &&
                "rounded-full bg-[var(--classic-surface)] px-3.5 py-2 rin-classic-shadow md:rounded-none md:bg-transparent md:p-0 md:shadow-none",
            )}
          >
            <a href={homeHref} class="flex items-center gap-2.5 min-w-0 group">
              {site.siteAvatar ? (
                <img
                  src={site.siteAvatar}
                  alt={site.siteName}
                  class={cx(
                    "object-cover border border-black/10 dark:border-white/10 shrink-0",
                    isCompact
                      ? "h-8 w-8 rounded-xl"
                      : "h-8 w-8 rounded-xl md:h-11 md:w-11 md:rounded-2xl",
                  )}
                />
              ) : null}
              <div class="min-w-0">
                <div
                  class={cx(
                    "font-bold tracking-tight text-[var(--classic-text)] truncate group-hover:text-[var(--classic-theme)] transition-colors",
                    isCompact ? "text-base" : "text-base md:text-xl",
                  )}
                >
                  {site.siteName}
                </div>
                {!isCompact && site.siteDescription ? (
                  <p class="hidden md:block text-xs text-[var(--classic-text-muted)] truncate max-w-[14rem]">
                    {site.siteDescription}
                  </p>
                ) : null}
              </div>
            </a>

            {!isCompact ? (
              <nav
                class="hidden md:flex items-center rounded-full bg-[var(--classic-surface)] px-3 rin-classic-shadow"
                aria-label="Main navigation"
              >
                {primaryNavItems.map((item) => (
                  <a
                    href={item.href}
                    aria-current={item.active ? "page" : undefined}
                    class={cx(
                      "px-3 py-2.5 text-[15px] font-medium whitespace-nowrap transition-colors",
                      item.active
                        ? "text-[var(--classic-theme)]"
                        : "text-[var(--classic-text)] hover:text-[var(--classic-theme)]",
                    )}
                  >
                    {item.label}
                  </a>
                ))}
              </nav>
            ) : null}

            <div class="flex items-center gap-1.5 shrink-0">
              {isCompact ? (
                <nav class="hidden md:flex items-center gap-1 mr-1" aria-label="Main navigation">
                  {primaryNavItems.map((item) => (
                    <a
                      href={item.href}
                      aria-current={item.active ? "page" : undefined}
                      class={cx(
                        "px-2.5 py-1.5 text-sm font-medium whitespace-nowrap transition-colors",
                        item.active
                          ? "text-[var(--classic-theme)]"
                          : "text-[var(--classic-text)] hover:text-[var(--classic-theme)]",
                      )}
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
                  class={cx(
                    "inline-flex items-center justify-center rounded-full text-[var(--classic-text)] hover:bg-[var(--classic-hover)] transition-colors",
                    isCompact
                      ? "h-8 w-8"
                      : "h-9 w-9 border border-black/10 dark:border-white/10 bg-[var(--classic-surface)]",
                  )}
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    aria-hidden="true"
                  >
                    <circle cx="11" cy="11" r="8" />
                    <path d="m21 21-4.3-4.3" />
                  </svg>
                  <span class="sr-only">{site.t("nav.search")}</span>
                </a>
              ) : null}

              <div class="classic-header-actions">{children}</div>

              {site.embeddedAdminEnabled ? (
                <a
                  href="/admin/"
                  aria-label={site.t("nav.admin")}
                  title={site.t("nav.admin")}
                  class={cx(
                    "hidden md:inline-flex items-center justify-center rounded-full text-[var(--classic-text)] hover:bg-[var(--classic-hover)] transition-colors",
                    isCompact
                      ? "h-8 w-8"
                      : "h-9 w-9 border border-black/10 dark:border-white/10 bg-[var(--classic-surface)]",
                  )}
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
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
                class={cx(
                  "md:hidden inline-flex items-center justify-center rounded-full text-[var(--classic-text)] hover:bg-[var(--classic-hover)] transition-colors cursor-pointer",
                  isCompact
                    ? "h-8 w-8"
                    : "h-9 w-9 border border-black/10 dark:border-white/10 bg-[var(--classic-surface)]",
                )}
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <line x1="4" x2="20" y1="12" y2="12" />
                  <line x1="4" x2="20" y1="6" y2="6" />
                  <line x1="4" x2="20" y1="18" y2="18" />
                </svg>
              </button>
            </div>
          </div>

          <nav
            id="classic-mobile-menu"
            class="hidden md:hidden mt-2 rounded-2xl bg-[var(--classic-surface)] border border-black/10 dark:border-white/10 rin-classic-shadow p-2 flex-col gap-0.5"
            aria-label="Mobile navigation"
          >
            {primaryNavItems.map((item) => (
              <a
                href={item.href}
                aria-current={item.active ? "page" : undefined}
                class={cx(
                  "px-3.5 py-2.5 rounded-xl text-sm font-medium transition-colors",
                  item.active
                    ? "text-[var(--classic-theme)] bg-[var(--classic-surface-muted)]"
                    : "text-[var(--classic-text)] hover:bg-[var(--classic-hover)]",
                )}
              >
                {item.label}
              </a>
            ))}
            {site.embeddedAdminEnabled ? (
              <a
                href="/admin/"
                class="px-3.5 py-2.5 rounded-xl text-sm font-medium text-[var(--classic-text)] hover:bg-[var(--classic-hover)] transition-colors"
              >
                {site.t("nav.admin")}
              </a>
            ) : null}
          </nav>
        </div>
      </header>

      <div class={isCompact ? "h-14" : "h-20 md:h-24"} aria-hidden="true" />
    </>
  );
}
