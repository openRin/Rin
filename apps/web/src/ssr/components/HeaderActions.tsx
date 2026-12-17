/** @jsxImportSource @openrin/jsx */
import { InlineScript } from "@openrin/jsx";
import type { ThemeSiteViewModel } from "@openrin/theme-sdk";
import { Icon } from "@openrin/ui/ssr";
import { Check, Languages, Moon, Sun } from "lucide";

interface Props {
  site: ThemeSiteViewModel;
  showThemeToggle?: boolean;
}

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
        <details class="rin-header-locale-menu">
          <summary
            class="rin-icon-btn"
            aria-label={site.t("common.language")}
            title={site.t("common.language")}
          >
            <Icon icon={Languages} size={16} />
          </summary>
          <ul class="rin-header-locale-dropdown">
            {site.localeLinks.map((link) => (
              <li key={link.locale} class="rin-header-locale-item">
                <a
                  href={link.href}
                  lang={link.locale}
                  hreflang={link.locale}
                  aria-current={link.active ? "page" : undefined}
                  class="rin-header-locale-link"
                >
                  <span>{link.label}</span>
                  {link.active && <Icon icon={Check} size={14} strokeWidth={2.2} />}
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
            class="rin-icon-btn"
            data-rin-theme-toggle=""
            data-light={site.t("common.lightMode")}
            data-dark={site.t("common.darkMode")}
            aria-label={site.t("common.darkMode")}
          >
            <Icon icon={Moon} size={16} class="rin-theme-toggle-moon" />
            <Icon icon={Sun} size={16} class="rin-theme-toggle-sun" />
          </button>
          <InlineScript code={toggleScript} />
        </>
      )}
    </>
  );
}
