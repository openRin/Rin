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
      <Column gap={6}>
        {friends.length === 0 ? (
          <RinEmptyState title={site.t("friends.empty")} />
        ) : (
          <Column gap={6}>
            {available.length > 0 ? (
              <Column as="section" gap={4} aria-labelledby="classic-friends-main">
                <Text
                  as="h1"
                  id="classic-friends-main"
                  size="sm"
                  tone="muted"
                  style="padding-top: 1rem;"
                >
                  {site.t("friends.title")}
                </Text>
                <Grid cols={4} gap={4}>
                  {available.map((friend) => (
                    <a
                      href={friend.siteUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      class="classic-friend-card"
                    >
                      <img
                        src={friend.avatarUrl}
                        alt={friend.name}
                        loading="lazy"
                        decoding="async"
                      />
                      <Text
                        as="h2"
                        size="md"
                        truncate
                        style="margin-top: 0.25rem; max-width: 100%;"
                      >
                        {friend.name}
                      </Text>
                      {friend.description ? (
                        <Text as="p" size="sm" tone="muted" clamp={2} style="max-width: 100%;">
                          {friend.description}
                        </Text>
                      ) : null}
                    </a>
                  ))}
                </Grid>
              </Column>
            ) : null}

            {away.length > 0 ? (
              <Column as="section" gap={4} aria-labelledby="classic-friends-away">
                <Text
                  as="h2"
                  id="classic-friends-away"
                  size="sm"
                  tone="muted"
                  style="padding-top: 1rem;"
                >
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
                        size="md"
                        truncate
                        style="margin-top: 0.25rem; max-width: 100%;"
                      >
                        {friend.name}
                      </Text>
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
