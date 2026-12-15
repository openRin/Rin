import { buildLocalizedPath } from "@rin/i18n/routing";
import type { ThemeSiteViewModel } from "@rin/theme-sdk";
import type { ClassicLabels } from "../labels.ts";

interface Props {
  site: ThemeSiteViewModel;
  labels: ClassicLabels;
}

export function ClassicFooter({ site, labels }: Props) {
  const currentYear = String(new Date().getFullYear());
  const rssHref = buildLocalizedPath("/rss.xml", site.locale, site.defaultLocale);
  const atomHref = buildLocalizedPath("/atom.xml", site.locale, site.defaultLocale);
  const jsonFeedHref = buildLocalizedPath("/feed.json", site.locale, site.defaultLocale);

  return (
    <footer class="mt-14 mb-8 px-4 flex flex-col items-center gap-3 text-xs text-[var(--classic-text-muted)]">
      <p class="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-center">
        <span>
          © {currentYear} {site.siteName}
        </span>
        <span aria-hidden="true">·</span>
        <span>Powered by Rin</span>
        <span aria-hidden="true">·</span>
        <a href={rssHref} class="hover:text-[var(--classic-text)] transition-colors">
          RSS
        </a>
        <a href={atomHref} class="hover:text-[var(--classic-text)] transition-colors">
          Atom
        </a>
        <a href={jsonFeedHref} class="hover:text-[var(--classic-text)] transition-colors">
          JSON
        </a>
        {site.embeddedAdminEnabled ? (
          <>
            <span aria-hidden="true">·</span>
            <a href="/admin/" class="hover:text-[var(--classic-text)] transition-colors">
              {site.t("nav.admin")}
            </a>
          </>
        ) : null}
      </p>

      <fieldset
        class="classic-mode-switch inline-flex items-center rounded-full border border-black/10 dark:border-white/10 p-[3px] m-0"
        aria-label={labels.appearanceGroup}
      >
        <button
          type="button"
          data-classic-mode="light"
          aria-pressed="false"
          aria-label={labels.light}
          title={labels.light}
          class="h-8 w-8 rounded-full flex items-center justify-center cursor-pointer"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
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
        <button
          type="button"
          data-classic-mode="auto"
          aria-pressed="true"
          aria-label={labels.system}
          title={labels.system}
          class="h-8 w-8 rounded-full flex items-center justify-center cursor-pointer"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <rect width="20" height="14" x="2" y="3" rx="2" />
            <line x1="8" x2="16" y1="21" y2="21" />
            <line x1="12" x2="12" y1="17" y2="21" />
          </svg>
        </button>
        <button
          type="button"
          data-classic-mode="dark"
          aria-pressed="false"
          aria-label={labels.dark}
          title={labels.dark}
          class="h-8 w-8 rounded-full flex items-center justify-center cursor-pointer"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
          </svg>
        </button>
      </fieldset>
    </footer>
  );
}
