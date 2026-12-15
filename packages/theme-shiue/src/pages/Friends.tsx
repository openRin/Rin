import {
  cx,
  type FriendsPageSlots,
  type FriendsPageViewModel,
  RawHtml,
  RinEmptyState,
  type ThemePageProps,
} from "@rin/theme-sdk";
import { getShiueLabels } from "../labels.ts";
import { BaseLayout } from "../layouts/BaseLayout.tsx";

export function Friends({
  model,
  slots,
  render,
}: ThemePageProps<FriendsPageViewModel, FriendsPageSlots>) {
  const { site, friends } = model;
  const noticeHtml = model.noticeHtml?.trim() ?? "";
  const hasNotice = noticeHtml.length > 0;
  const labels = getShiueLabels(site.locale);
  const available = friends.filter((f) => f.healthStatus !== "unreachable");
  const away = friends.filter((f) => f.healthStatus === "unreachable");

  return (
    <BaseLayout
      site={site}
      render={render}
      headerActions={slots.headerActions}
      title={site.t("friends.title")}
      description={site.t("friends.subtitle")}
    >
      <header class={cx("shiue-page-heading", !hasNotice && "shiue-page-heading--split")}>
        <h1>{site.t("friends.title")}</h1>
        <p>{labels.friendsCount(friends.length)}</p>
        {!hasNotice && slots.friendApply ? (
          <div class="shiue-page-heading-action">{slots.friendApply}</div>
        ) : null}
      </header>

      {friends.length === 0 ? (
        <RinEmptyState title={site.t("friends.empty")} />
      ) : (
        <>
          <div class="shiue-friend-grid">
            {available.map((friend) => (
              <a
                class="shiue-friend-card"
                href={friend.siteUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                <img src={friend.avatarUrl} alt={friend.name} loading="lazy" decoding="async" />
                <h2>{friend.name}</h2>
                {friend.description ? <p>{friend.description}</p> : null}
              </a>
            ))}
          </div>

          {away.length > 0 ? (
            <section aria-labelledby="shiue-friends-away">
              <h2 class="shiue-friend-section-heading" id="shiue-friends-away">
                {labels.awayHeading}
              </h2>
              <div class="shiue-friend-grid">
                {away.map((friend) => (
                  <a
                    class="shiue-friend-card shiue-friend-card--away"
                    href={friend.siteUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <img src={friend.avatarUrl} alt={friend.name} loading="lazy" decoding="async" />
                    <h3>{friend.name}</h3>
                    {friend.description ? <p>{friend.description}</p> : null}
                    <p class="shiue-friend-status">{site.t("friends.unreachable")}</p>
                  </a>
                ))}
              </div>
            </section>
          ) : null}
        </>
      )}

      {hasNotice ? (
        <section class="shiue-friend-notice">
          <div class="shiue-friend-notice-header">
            <h2>{site.t("friends.applyTitle")}</h2>
            {slots.friendApply}
          </div>
          <div class="rin-prose shiue-prose shiue-friend-notice-body">
            <RawHtml html={noticeHtml} />
          </div>
        </section>
      ) : null}
    </BaseLayout>
  );
}
