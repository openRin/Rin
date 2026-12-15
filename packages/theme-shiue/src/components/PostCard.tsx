import type { EntrySummaryDTO } from "@rin/contracts/lite";
import { buildLocalizedPath } from "@rin/i18n/routing";
import type { ThemeSiteViewModel } from "@rin/theme-sdk";

interface Props {
  entry: EntrySummaryDTO;
  site: ThemeSiteViewModel;
  eager?: boolean;
}

export function PostCard({ entry, site, eager = false }: Props) {
  const href = buildLocalizedPath(`/post/${entry.slug}`, site.locale, site.defaultLocale);
  const dateText = (entry.publishedAt ?? entry.updatedAt).slice(0, 10);
  const visibleTags = entry.tags.slice(0, 2);

  return (
    <article class="shiue-post-card">
      {entry.coverImage ? (
        <a class="shiue-card-cover" href={href} tabindex={-1}>
          <img
            src={entry.coverImage}
            alt={entry.title}
            loading={eager ? "eager" : "lazy"}
            decoding="async"
          />
        </a>
      ) : null}

      <div class="shiue-card-taxonomy">
        {entry.pinned ? <span class="shiue-pin-pill">{site.t("entry.pinned")}</span> : null}
        {visibleTags.length > 0 ? (
          visibleTags.map((tag) => (
            <a href={buildLocalizedPath(`/tags/${tag.slug}`, site.locale, site.defaultLocale)}>
              # {tag.name}
            </a>
          ))
        ) : (
          <span>{site.siteName}</span>
        )}
      </div>

      <h2 class="shiue-card-title">
        <a href={href}>{entry.title}</a>
      </h2>

      {entry.summary ? <p class="shiue-card-summary">{entry.summary}</p> : null}

      <div class="shiue-card-meta">
        <time datetime={entry.publishedAt ?? entry.updatedAt}>{dateText}</time>
        <span>{site.t("entry.readingTime", { minutes: entry.readingTimeMinutes })}</span>
      </div>
    </article>
  );
}
