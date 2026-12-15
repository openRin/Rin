import {
  type MomentsPageViewModel,
  RawHtml,
  RinEmptyState,
  type ThemePageProps,
} from "@rin/theme-sdk";
import { BaseLayout } from "../layouts/BaseLayout.tsx";

export function Moments({ model, slots, render }: ThemePageProps<MomentsPageViewModel>) {
  const { site, moments } = model;

  return (
    <BaseLayout
      site={site}
      render={render}
      headerActions={slots.headerActions}
      title={site.t("moments.title")}
      description={site.t("moments.subtitle")}
    >
      <header class="shiue-page-heading">
        <h1>{site.t("moments.title")}</h1>
      </header>

      {moments.length === 0 ? (
        <RinEmptyState title={site.t("moments.empty")} />
      ) : (
        <div class="space-y-5">
          {moments.map((moment) => (
            <article class="shiue-moment-card">
              <div class="flex items-center justify-between text-xs text-[var(--shiue-muted)] mb-3">
                <span class="font-semibold text-[var(--shiue-text)]">{moment.authorName}</span>
                <time datetime={moment.createdAt}>
                  {moment.createdAt.slice(0, 16).replace("T", " ")}
                </time>
              </div>
              <div class="rin-prose shiue-prose text-sm">
                <RawHtml html={moment.renderedHtml} />
              </div>
              {moment.media.length > 0 ? (
                <div class="mt-4 grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  {moment.media.map((url) => (
                    <img
                      src={url}
                      alt=""
                      loading="lazy"
                      class="rounded-[var(--shiue-radius-surface)] object-cover aspect-square w-full border border-[var(--shiue-border)]"
                    />
                  ))}
                </div>
              ) : null}
            </article>
          ))}
        </div>
      )}
    </BaseLayout>
  );
}
