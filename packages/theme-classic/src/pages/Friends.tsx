import { RawHtml } from "@openrin/jsx";
import { RinImage, type ThemePageProps } from "@openrin/theme-sdk";
import { Column, Grid, Icon, RinEmptyState, Row, Text } from "@openrin/ui/ssr";
import { ChevronDown } from "lucide";
import { BaseLayout } from "../layouts/BaseLayout.tsx";
import type { FriendsPageSlots, FriendsPageViewModel } from "../types.ts";

function safeHttpHref(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

export function Friends({
  model,
  slots,
  render,
}: ThemePageProps<FriendsPageViewModel, FriendsPageSlots>) {
  const { site, friends } = model;
  const noticeHtml = model.noticeHtml?.trim() ?? "";
  const hasNotice = noticeHtml.length > 0;
  const available = friends.filter((friend) => friend.healthStatus !== "unreachable");
  const away = friends.filter((friend) => friend.healthStatus === "unreachable");

  const renderFriendCard = (friend: FriendsPageViewModel["friends"][number], isAway: boolean) => {
    const href = safeHttpHref(friend.siteUrl);
    const cardClass = isAway ? "classic-friend-card is-away" : "classic-friend-card";
    const body = (
      <>
        <RinImage src={friend.avatarUrl} alt={friend.name} size="xs" referrerpolicy="no-referrer" />
        <Text
          as={isAway ? "h3" : "h2"}
          size="md"
          truncate
          style="margin-top: 0.25rem; max-width: 100%;"
        >
          {friend.name}
        </Text>
        {!isAway && friend.description ? (
          <Text as="p" size="sm" tone="muted" clamp={2} style="max-width: 100%;">
            {friend.description}
          </Text>
        ) : null}
      </>
    );
    if (!href) {
      return <div class={cardClass}>{body}</div>;
    }
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" class={cardClass}>
        {body}
      </a>
    );
  };

  return (
    <BaseLayout
      site={site}
      render={render}
      headerActions={slots.headerActions}
      title={site.t("friends.title")}
      description={site.t("friends.subtitle")}
    >
      <Column gap={6}>
        <Row as="header" gap={4} align="center" justify="between" wrap class="classic-page-header">
          <h1 class="classic-page-title">{site.t("friends.title")}</h1>
          <Row gap={2} align="center" wrap class="classic-friends-toolbar">
            {hasNotice ? (
              <details class="classic-friend-notice">
                <summary class="classic-surface-pill classic-friend-notice-toggle">
                  <span>{site.t("friends.applyTitle")}</span>
                  <Icon icon={ChevronDown} size={14} class="classic-friend-notice-chevron" />
                </summary>
                <div class="classic-panel classic-shadow classic-friend-notice-panel">
                  <div class="rin-prose classic-prose classic-friend-notice-body">
                    <RawHtml html={noticeHtml} />
                  </div>
                </div>
              </details>
            ) : null}
            {slots.friendApply}
          </Row>
        </Row>

        {friends.length === 0 ? (
          <RinEmptyState title={site.t("friends.empty")} />
        ) : (
          <Column gap={6}>
            {available.length > 0 ? (
              <Column as="section" gap={4} aria-label={site.t("friends.title")}>
                <Grid cols={4} gap={4}>
                  {available.map((friend) => renderFriendCard(friend, false))}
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
                  {site.t("friends.unreachable")}
                </Text>
                <Grid cols={4} gap={4}>
                  {away.map((friend) => renderFriendCard(friend, true))}
                </Grid>
              </Column>
            ) : null}
          </Column>
        )}
      </Column>
    </BaseLayout>
  );
}
