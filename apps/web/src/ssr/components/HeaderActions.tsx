/** @jsxImportSource hono/jsx */
import { cx, InlineScript, type ThemeSiteViewModel } from "@rin/theme-sdk";

interface Props {
  site: ThemeSiteViewModel;
  showThemeToggle?: boolean;
}

const iconBtnClass =
  "inline-flex h-8 w-8 items-center justify-center rounded-full text-[var(--rin-text-muted)] hover:bg-[var(--rin-surface-muted)] hover:text-[var(--rin-text)] focus-visible:outline-2 focus-visible:outline-[var(--rin-accent)] transition-colors cursor-pointer list-none [&::-webkit-details-marker]:hidden";

const toggleScript = `(() => {
  const button = document.currentScript.previousElementSibling;
  const root = document.documentElement;
  const update = () => button.setAttribute("aria-label", root.classList.contains("dark") ? button.dataset.light : button.dataset.dark);
  update();
  button.addEventListener("click", () => {
    const dark = root.classList.toggle("dark");
    update();
    try { localStorage.setItem("rin-theme-mode", dark ? "dark" : "light"); } catch {}
  });
})();`;

export function HeaderActions({ site, showThemeToggle = true }: Props) {
  return (
    <>
      {site.localeLinks.length > 1 && (
        <details class="relative group">
          <summary
            class={iconBtnClass}
            aria-label={site.t("common.language")}
            title={site.t("common.language")}
          >
            <svg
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
              <path d="m5 8 6 6" />
              <path d="m4 14 6-6 2-3" />
              <path d="M2 5h12" />
              <path d="M7 2h1" />
              <path d="m22 22-5-10-5 10" />
              <path d="M14 18h6" />
            </svg>
          </summary>
          <ul class="absolute right-0 z-50 mt-2 min-w-40 rounded-xl border border-[var(--rin-border)] bg-[var(--rin-surface)]/95 backdrop-blur-md p-1.5 text-xs shadow-lg">
            {site.localeLinks.map((link) => (
              <li key={link.locale} class="list-none">
                <a
                  href={link.href}
                  lang={link.locale}
                  hreflang={link.locale}
                  aria-current={link.active ? "page" : undefined}
                  class={cx(
                    "flex items-center justify-between gap-3 rounded-lg px-2.5 py-2 transition-colors",
                    link.active
                      ? "bg-[var(--rin-accent)]/10 font-medium text-[var(--rin-accent)]"
                      : "text-[var(--rin-text)] hover:bg-[var(--rin-surface-muted)]",
                  )}
                >
                  <span>{link.label}</span>
                  {link.active && (
                    <svg
                      width="14"
                      height="14"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2.2"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      aria-hidden="true"
                    >
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  )}
                </a>
              </li>
            ))}
          </ul>
        </details>
      )}
      {showThemeToggle && (
        <>
          <button
            type="button"
            class={iconBtnClass}
            data-rin-theme-toggle=""
            data-light={site.t("common.lightMode")}
            data-dark={site.t("common.darkMode")}
            aria-label={site.t("common.darkMode")}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              class="dark:hidden"
              aria-hidden="true"
            >
              <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
            </svg>
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              class="hidden dark:block"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2" />
              <path d="M12 20v2" />
              <path d="m4.93 4.93 1.41 1.41" />
              <path d="m17.66 17.66 1.41 1.41" />
              <path d="M2 12h2" />
              <path d="M20 12h2" />
              <path d="m6.34 17.66-1.41 1.41" />
              <path d="m19.07 4.93-1.41 1.41" />
            </svg>
          </button>
          <InlineScript code={toggleScript} />
        </>
      )}
    </>
  );
}
