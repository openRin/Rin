/** @jsxImportSource hono/jsx */
import { InlineScript, type ThemeSiteViewModel } from "@rin/theme-sdk";

interface Props {
  site: ThemeSiteViewModel;
  showThemeToggle?: boolean;
}

const buttonClass =
  "inline-flex h-8 items-center justify-center gap-2 rounded-[var(--rin-radius-md)] px-3 text-xs font-medium text-[var(--rin-text-muted)] hover:bg-[var(--rin-surface)] hover:text-[var(--rin-text)] cursor-pointer";

const toggleScript = `(() => {
  const button = document.currentScript.previousElementSibling;
  const root = document.documentElement;
  const update = () => button.ariaLabel = root.classList.contains("dark") ? button.dataset.light : button.dataset.dark;
  update();
  button.onclick = () => {
    const dark = root.classList.toggle("dark");
    update();
    try { localStorage.setItem("rin-theme-mode", dark ? "dark" : "light"); } catch {}
  };
})();`;

export function HeaderActions({ site, showThemeToggle = true }: Props) {
  return (
    <>
      {site.localeLinks.length > 1 && (
        <details class="relative">
          <summary class={buttonClass} aria-label={site.t("common.language")}>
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
              <path d="m5 8 6 6 M4 14l6-6 2-3 M2 5h12 M7 2h1 M22 22l-5-10-5 10 M14 18h6" />
            </svg>
          </summary>
          <ul class="absolute right-0 z-50 mt-1 min-w-36 rounded-[var(--rin-radius-md)] border border-[var(--rin-border)] bg-[var(--rin-surface)] p-1 text-sm shadow-lg">
            {site.localeLinks.map((link) => (
              <li key={link.locale}>
                <a
                  href={link.href}
                  lang={link.locale}
                  hreflang={link.locale}
                  aria-current={link.active ? "page" : undefined}
                  class="flex items-center justify-between gap-3 rounded px-3 py-2 hover:bg-[var(--rin-accent)]/10 aria-[current=page]:text-[var(--rin-accent)]"
                >
                  {link.label}
                  {link.active && <span aria-hidden="true">✓</span>}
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
            class={buttonClass}
            data-rin-theme-toggle=""
            data-light={site.t("common.lightMode")}
            data-dark={site.t("common.darkMode")}
            aria-label={site.t("common.darkMode")}
          >
            <span aria-hidden="true" class="text-base dark:hidden">
              ☾
            </span>
            <span aria-hidden="true" class="hidden text-base dark:inline">
              ☀
            </span>
          </button>
          <InlineScript code={toggleScript} />
        </>
      )}
    </>
  );
}
