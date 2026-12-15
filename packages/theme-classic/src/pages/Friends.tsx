import {
  Column,
  type FriendsPageSlots,
  type FriendsPageViewModel,
  Grid,
  RinEmptyState,
  Text,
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
      <header class="classic-page-header">
        <h1 class="classic-page-title">{site.t("friends.title")}</h1>
        <p class="classic-page-subtitle">{site.t("friends.subtitle")}</p>
      </header>

      <Column gap={8}>
        {friends.length === 0 ? (
          <RinEmptyState title={site.t("friends.empty")} />
        ) : (
          <Column gap={8}>
            {available.length > 0 ? (
              <Grid cols={4} gap={4}>
                {available.map((friend) => (
                  <a
                    href={friend.siteUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    class="classic-friend-card"
                  >
                    <img src={friend.avatarUrl} alt={friend.name} loading="lazy" decoding="async" />
                    <Text
                      as="h2"
                      size="sm"
                      weight="bold"
                      truncate
                      style="margin-top: 0.75rem; max-width: 100%;"
                    >
                      {friend.name}
                    </Text>
                    {friend.description ? (
                      <Text as="p" size="xs" tone="muted" clamp={2} style="margin-top: 0.25rem;">
                        {friend.description}
                      </Text>
                    ) : null}
                  </a>
                ))}
              </Grid>
            ) : null}

            {away.length > 0 ? (
              <Column as="section" gap={3} aria-labelledby="classic-friends-away">
                <Text as="h2" id="classic-friends-away" size="sm" weight="semibold" tone="muted">
                  {labels.awayHeading}
                </Text>
                <Grid cols={4} gap={4}>
                  {away.map((friend) => (
                    <a
                      href={friend.siteUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      class="classic-friend-card is-away"
                    >
                      <img
                        src={friend.avatarUrl}
                        alt={friend.name}
                        loading="lazy"
                        decoding="async"
                      />
                      <Text
                        as="h3"
                        size="sm"
                        weight="bold"
                        truncate
                        style="margin-top: 0.75rem; max-width: 100%;"
                      >
                        {friend.name}
                      </Text>
                      {friend.description ? (
                        <Text as="p" size="xs" tone="muted" clamp={2} style="margin-top: 0.25rem;">
                          {friend.description}
                        </Text>
                      ) : null}
                    </a>
                  ))}
                </Grid>
              </Column>
            ) : null}
          </Column>
        )}

        {slots.friendApply ? <div class="classic-panel">{slots.friendApply}</div> : null}
      </Column>
    </BaseLayout>
  );
}
