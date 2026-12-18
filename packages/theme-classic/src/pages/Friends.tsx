import { RawHtml } from "@openrin/jsx";
import { RinImage, type ThemePageProps } from "@openrin/theme-sdk";
import { Column, Grid, RinEmptyState, Row, Text } from "@openrin/ui/ssr";
import { getClassicLabels } from "../labels.ts";
import { BaseLayout } from "../layouts/BaseLayout.tsx";
import type { FriendsPageSlots, FriendsPageViewModel } from "../types.ts";

export function Friends({
  model,
  slots,
  render,
}: ThemePageProps<FriendsPageViewModel, FriendsPageSlots>) {
  const { site, friends } = model;
  const noticeHtml = model.noticeHtml?.trim() ?? "";
  const hasNotice = noticeHtml.length > 0;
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
        {!hasNotice ? (
          <Row
            as="header"
            gap={4}
            align="center"
            justify="between"
            wrap
            class="classic-page-header"
          >
            <h1 class="classic-page-title">{site.t("friends.title")}</h1>
            {slots.friendApply}
          </Row>
        ) : (
          <header class="classic-page-header">
            <h1 class="classic-page-title">{site.t("friends.title")}</h1>
          </header>
        )}

        {friends.length === 0 ? (
          <RinEmptyState title={site.t("friends.empty")} />
        ) : (
          <Column gap={6}>
            {available.length > 0 ? (
              <Column as="section" gap={4} aria-label={site.t("friends.title")}>
                <Grid cols={4} gap={4}>
                  {available.map((friend) => (
                    <a
                      href={friend.siteUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      class="classic-friend-card"
                    >
                      <RinImage
                        src={friend.avatarUrl}
                        alt={friend.name}
                        size="xs"
                        referrerpolicy="no-referrer"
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
                  style="padding-top: 0.5rem;"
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
                      <RinImage
                        src={friend.avatarUrl}
                        alt={friend.name}
                        size="xs"
                        referrerpolicy="no-referrer"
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

        {hasNotice ? (
          <section class="classic-panel classic-friend-notice">
            <Row gap={3} align="center" justify="between" wrap class="classic-friend-notice-header">
              <Text as="h2" size="md" weight="semibold">
                {site.t("friends.applyTitle")}
              </Text>
              {slots.friendApply}
            </Row>
            <div class="rin-prose classic-prose classic-friend-notice-body">
              <RawHtml html={noticeHtml} />
            </div>
          </section>
        ) : null}
      </Column>
    </BaseLayout>
  );
}
