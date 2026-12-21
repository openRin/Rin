import { RawHtml } from "@openrin/jsx";
import { RinImage, type ThemePageProps } from "@openrin/theme-sdk";
import { Column, Grid, Icon, RinEmptyState, Row, Text } from "@openrin/ui/ssr";
import { Info, X } from "lucide";
import { getClassicLabels } from "../labels.ts";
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
  const labels = getClassicLabels(site.locale);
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
              <button
                type="button"
                class="rin-button classic-friend-notice-trigger"
                data-variant="secondary"
                data-size="sm"
                aria-haspopup="dialog"
                aria-controls="classic-friend-notice-dialog"
                data-classic-dialog-open="classic-friend-notice-dialog"
              >
                <Icon icon={Info} size={14} />
                <span>{labels.friendNoticeButton}</span>
              </button>
            ) : null}
            {slots.friendApply}
          </Row>
        </Row>

        {hasNotice ? (
          <dialog
            id="classic-friend-notice-dialog"
            class="classic-friend-notice-dialog"
            aria-labelledby="classic-friend-notice-title"
          >
            <div class="classic-friend-notice-dialog-inner">
              <div class="rin-dialog-header classic-friend-notice-header">
                <h2 id="classic-friend-notice-title" class="rin-dialog-title">
                  {labels.friendNoticeTitle}
                </h2>
                <button
                  type="button"
                  class="rin-dialog-close"
                  aria-label={labels.closeDialog}
                  data-classic-dialog-close=""
                >
                  <Icon icon={X} size={16} />
                </button>
              </div>
              <div class="rin-dialog-body classic-friend-notice-scroll">
                <div class="rin-prose classic-prose classic-friend-notice-body">
                  <RawHtml html={noticeHtml} />
                </div>
              </div>
            </div>
          </dialog>
        ) : null}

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
