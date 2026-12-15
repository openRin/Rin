import {
  type FriendsPageSlots,
  type FriendsPageViewModel,
  RinEmptyState,
  type ThemePageProps,
} from "@rin/theme-sdk";
import { getClassicLabels } from "../labels.ts";
import { BaseLayout } from "../layouts/BaseLayout.tsx";

export function Friends({
  model,
  slots,
  render,
}: ThemePageProps<FriendsPageViewModel, FriendsPageSlots>) {
  const { site, friends } = model;
  const labels = getClassicLabels(site.locale);
  const available = friends.filter((friend) => friend.healthStatus !== "unreachable");
  const away = friends.filter((friend) => friend.healthStatus === "unreachable");

  return (
    <BaseLayout
      site={site}
      render={render}
      headerActions={slots.headerActions}
      title={site.t("friends.title")}
      description={site.t("friends.subtitle")}
    >
      <header class="mb-6">
        <h1 class="text-4xl font-bold text-[var(--classic-text)]">{site.t("friends.title")}</h1>
        <p class="mt-2.5 text-sm text-[var(--classic-text-muted)]">{site.t("friends.subtitle")}</p>
      </header>

      {friends.length === 0 ? (
        <RinEmptyState title={site.t("friends.empty")} />
      ) : (
        <div class="space-y-8">
          {available.length > 0 ? (
            <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
              {available.map((friend) => (
                <a
                  href={friend.siteUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  class="rounded-xl bg-[var(--classic-surface)] p-4 flex flex-col items-center text-center transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md group"
                >
                  <img
                    src={friend.avatarUrl}
                    alt={friend.name}
                    loading="lazy"
                    decoding="async"
                    class="w-16 h-16 rounded-full object-cover border border-black/10 dark:border-white/10"
                  />
                  <h2 class="mt-3 text-sm font-bold text-[var(--classic-text)] group-hover:text-[var(--classic-theme)] transition-colors truncate max-w-full">
                    {friend.name}
                  </h2>
                  {friend.description ? (
                    <p class="mt-1 text-xs text-[var(--classic-text-muted)] line-clamp-2">
                      {friend.description}
                    </p>
                  ) : null}
                </a>
              ))}
            </div>
          ) : null}

          {away.length > 0 ? (
            <section aria-labelledby="classic-friends-away">
              <h2
                id="classic-friends-away"
                class="text-sm font-semibold text-[var(--classic-text-muted)] mb-3"
              >
                {labels.awayHeading}
              </h2>
              <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
                {away.map((friend) => (
                  <a
                    href={friend.siteUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    class="rounded-xl bg-[var(--classic-surface)] p-4 flex flex-col items-center text-center opacity-65 hover:opacity-100 transition-opacity"
                  >
                    <img
                      src={friend.avatarUrl}
                      alt={friend.name}
                      loading="lazy"
                      decoding="async"
                      class="w-16 h-16 rounded-full object-cover grayscale border border-black/10 dark:border-white/10"
                    />
                    <h3 class="mt-3 text-sm font-bold text-[var(--classic-text)] truncate max-w-full">
                      {friend.name}
                    </h3>
                    {friend.description ? (
                      <p class="mt-1 text-xs text-[var(--classic-text-muted)] line-clamp-2">
                        {friend.description}
                      </p>
                    ) : null}
                  </a>
                ))}
              </div>
            </section>
          ) : null}
        </div>
      )}

      {slots.friendApply ? (
        <div class="mt-8 rounded-2xl bg-[var(--classic-surface)] p-6">{slots.friendApply}</div>
      ) : null}
    </BaseLayout>
  );
}
