import {
  Column,
  Grid,
  type MomentsPageViewModel,
  RawHtml,
  RinEmptyState,
  Row,
  Text,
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
      <h1 class="shiue-page-heading">{site.t("moments.title")}</h1>

      {moments.length === 0 ? (
        <RinEmptyState title={site.t("moments.empty")} />
      ) : (
        <Column gap={5}>
          {moments.map((moment) => (
            <article class="shiue-moment-card">
              <Column gap={3}>
                <Row gap={2} align="center" justify="between">
                  <Text size="xs" weight="semibold">
                    {moment.authorName}
                  </Text>
                  <Text as="time" size="xs" tone="muted">
                    {moment.createdAt.slice(0, 16).replace("T", " ")}
                  </Text>
                </Row>
                <div class="rin-prose shiue-prose" style="font-size: 0.875rem;">
                  <RawHtml html={moment.renderedHtml} />
                </div>
                {moment.media.length > 0 ? (
                  <Grid cols={3} gap={2} style="margin-top: 0.25rem;">
                    {moment.media.map((url) => (
                      <img src={url} alt="" loading="lazy" class="shiue-moment-media" />
                    ))}
                  </Grid>
                ) : null}
              </Column>
            </article>
          ))}
        </Column>
      )}
    </BaseLayout>
  );
}
