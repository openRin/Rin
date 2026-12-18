import { RawHtml } from "@openrin/jsx";
import { Avatar, RinImage, type ThemePageProps } from "@openrin/theme-sdk";
import { Column, Grid, RinEmptyState, Row, Text } from "@openrin/ui/ssr";
import { getClassicLabels } from "../labels.ts";
import { BaseLayout } from "../layouts/BaseLayout.tsx";
import type { MomentsPageViewModel } from "../types.ts";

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
      {(() => {
        const hasCode = moments.some((m) => m.renderedHtml.includes("<pre"));
        const hasMath = moments.some(
          (m) =>
            m.renderedHtml.includes("data-rin-math=") || m.renderedHtml.includes('class="katex'),
        );
        const hasMermaid = moments.some((m) => m.renderedHtml.includes('data-language="mermaid"'));
        const hasImages = moments.some(
          (m) => m.media.length > 0 || m.renderedHtml.includes("<img"),
        );
        return hasCode || hasMath || hasMermaid || hasImages ? (
          <div
            hidden
            data-rin-prose-enhance=""
            data-copy-label={site.t("entry.copyCode")}
            data-copied-label={site.t("entry.copiedCode")}
            data-has-code={hasCode}
            data-has-math={hasMath}
            data-has-mermaid={hasMermaid}
            data-has-images={hasImages}
          />
        ) : null;
      })()}
    </BaseLayout>
  );
}
