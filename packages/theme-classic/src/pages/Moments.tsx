import {
  Avatar,
  Column,
  Grid,
  type MomentsPageViewModel,
  RawHtml,
  RinEmptyState,
  RinImage,
  Row,
  Text,
  type ThemePageProps,
} from "@openrin/theme-sdk";
import { getClassicLabels } from "../labels.ts";
import { BaseLayout } from "../layouts/BaseLayout.tsx";

export function Moments({ model, slots, render }: ThemePageProps<MomentsPageViewModel>) {
  const { site, moments, total } = model;
  const labels = getClassicLabels(site.locale);

  return (
    <BaseLayout
      site={site}
      render={render}
      headerActions={slots.headerActions}
      title={site.t("moments.title")}
      description={site.t("moments.subtitle")}
    >
      <header class="classic-page-header">
        <h1 class="classic-page-title">{site.t("moments.title")}</h1>
        <p class="classic-page-subtitle">{labels.momentsCount(total)}</p>
      </header>

      {moments.length === 0 ? (
        <RinEmptyState title={site.t("moments.empty")} />
      ) : (
        <Column gap={6}>
          {moments.map((moment) => (
            <article class="classic-moment-card">
              <Column gap={2}>
                <Row gap={3} align="center">
                  <Avatar
                    src={moment.authorAvatar}
                    alt={moment.authorName}
                    name={moment.authorName}
                    size="md"
                  />
                  <Column gap={0}>
                    <Text size="sm" weight="medium" truncate>
                      {moment.authorName}
                    </Text>
                    <time
                      datetime={moment.createdAt}
                      class="rin-text"
                      data-size="xs"
                      data-tone="muted"
                    >
                      {moment.createdAt.slice(0, 16).replace("T", " ")}
                    </time>
                  </Column>
                </Row>

                <div class="rin-prose classic-prose" style="font-size: 0.9375rem;">
                  <RawHtml html={moment.renderedHtml} />
                </div>

                {moment.media.length > 0 ? (
                  <Grid cols={3} gap={2}>
                    {moment.media.map((url) => (
                      <RinImage
                        src={url}
                        alt=""
                        size="md"
                        sizes="(max-width: 768px) 100vw, 320px"
                        class="classic-moment-media"
                        data-rin-lightbox-target=""
                      />
                    ))}
                  </Grid>
                ) : null}
              </Column>
            </article>
          ))}
        </Column>
      )}
      {moments.some((m) => m.media.length > 0 || m.renderedHtml.includes("<img")) ? (
        <div hidden data-rin-prose-enhance="" data-has-images="" />
      ) : null}
    </BaseLayout>
  );
}
