import type { EntrySummaryDTO } from "@rin/contracts/lite";
import { buildLocalizedPath } from "@rin/i18n/routing";
import { cx, type ThemeSiteViewModel } from "@rin/theme-sdk";

interface Props {
  entry: EntrySummaryDTO;
  site: ThemeSiteViewModel;
  variant: "default" | "editorial";
}

export function FeedCard({ entry, site, variant }: Props) {
  const href = buildLocalizedPath(`/post/${entry.slug}`, site.locale, site.defaultLocale);
  const publishedDate = (entry.publishedAt ?? entry.updatedAt).slice(0, 10);
  const updatedDate = entry.updatedAt.slice(0, 10);
  const isEditorial = variant === "editorial";

  return (
    <article
      class={cx(
        "break-inside-avoid transition-all duration-200 bg-[var(--classic-surface)]",
        isEditorial
          ? "rounded-[28px] border border-black/10 dark:border-white/10 p-3 shadow-sm hover:shadow-xl"
          : "rounded-2xl p-6 hover:shadow-lg",
      )}
    >
      {entry.coverImage ? (
        <a
          href={href}
          class={cx(
            "block overflow-hidden aspect-video",
            isEditorial ? "rounded-2xl" : "rounded-xl mb-4",
          )}
        >
          <img
            src={entry.coverImage}
            alt={entry.title}
            loading="lazy"
            decoding="async"
            class="w-full h-full object-cover transition-transform duration-300 hover:scale-[1.03]"
          />
        </a>
      ) : null}

      <div class={cx(isEditorial && "px-3 pt-4 pb-2")}>
        <h2 class="text-xl font-bold leading-snug text-[var(--classic-text)]">
          <a href={href} class="hover:text-[var(--classic-theme)] transition-colors">
            {entry.title}
          </a>
        </h2>

        <div class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--classic-text-muted)]">
          <time datetime={entry.publishedAt ?? entry.updatedAt}>
            {site.t("entry.publishedOn")} {publishedDate}
          </time>
          {updatedDate !== publishedDate ? (
            <time datetime={entry.updatedAt}>
              {site.t("entry.updatedOn")} {updatedDate}
            </time>
          ) : null}
          {entry.pinned ? (
            <span class="font-semibold text-[var(--classic-theme)]">{site.t("entry.pinned")}</span>
          ) : null}
        </div>

        {entry.summary ? (
          <p class="mt-2.5 text-sm leading-relaxed text-[var(--classic-text-muted)] line-clamp-4">
            {entry.summary}
          </p>
        ) : null}

        {entry.tags.length > 0 ? (
          <div class="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-xs text-[var(--classic-text-muted)]">
            {entry.tags.map((tag) => (
              <a
                href={buildLocalizedPath(`/tags/${tag.slug}`, site.locale, site.defaultLocale)}
                class="hover:text-[var(--classic-theme)] transition-colors"
              >
                <span class="italic opacity-60 mr-0.5">#</span>
                {tag.name}
              </a>
            ))}
          </div>
        ) : null}
      </div>
    </article>
  );
}
