import { LOCALE_LABELS } from "@openrin/contracts/lite";
import { buildLocalizedPath } from "@openrin/i18n/routing";
import { RawHtml } from "@openrin/jsx";
import { Avatar, RinImage, type ThemePageProps } from "@openrin/theme-sdk";
import { Column, Icon, Row, Text } from "@openrin/ui/ssr";
import { Folder, Lock, Sparkles } from "lucide";
import { ClassicToc } from "../components/ClassicToc.tsx";
import { getClassicLabels } from "../labels.ts";
import { BaseLayout } from "../layouts/BaseLayout.tsx";
import type { EntryPageSlots, EntryPageViewModel } from "../types.ts";

const IMG_SRC_RE = /<img\b[^>]*?\ssrc=(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi;

function normalizeImageComparable(raw: string): { host: string | null; pathname: string } | null {
  const cleaned = raw.trim().replace(/&amp;/gi, "&").split("#")[0]?.trim() ?? "";
  if (!cleaned) return null;
  const isRelative = !cleaned.startsWith("//") && !/^[a-z][a-z0-9+.-]*:/i.test(cleaned);
  try {
    const parsed = new URL(cleaned, "https://rin.local");
    let pathname = parsed.pathname;
    try {
      pathname = decodeURIComponent(pathname);
    } catch {
      // Keep raw pathname if percent-encoding is malformed
    }
    if (pathname.length > 1 && pathname.endsWith("/")) {
      pathname = pathname.slice(0, -1);
    }
    return { host: isRelative ? null : parsed.host.toLowerCase(), pathname };
  } catch {
    return null;
  }
}

export function isCoverDuplicatedInProse(coverImage: string, renderedHtml: string): boolean {
  if (!coverImage || !renderedHtml) return false;
  const cover = normalizeImageComparable(coverImage);
  if (!cover) return false;
  for (const match of renderedHtml.matchAll(IMG_SRC_RE)) {
    const src = match[1] ?? match[2] ?? match[3] ?? "";
    if (!src) continue;
    const bodyImg = normalizeImageComparable(src);
    if (!bodyImg) continue;
    if (cover.pathname !== bodyImg.pathname) continue;
    if (cover.host !== null && bodyImg.host !== null && cover.host !== bodyImg.host) continue;
    return true;
  }
  return false;
}

export function Entry({
  model,
  slots,
  render,
}: ThemePageProps<EntryPageViewModel, EntryPageSlots>) {
  const { site, entry } = model;
  const labels = getClassicLabels(site.locale);
  const publishedDate = (entry.publishedAt ?? entry.updatedAt).slice(0, 10);
  const updatedDate = entry.updatedAt.slice(0, 10);
  const isProtected = Boolean(entry.isProtected);
  const hasToc = !isProtected && entry.toc.length > 1;
  const showCover =
    !isProtected &&
    site.themeSettings.showCoverInEntry === true &&
    Boolean(entry.coverImage) &&
    !isCoverDuplicatedInProse(entry.coverImage!, entry.renderedHtml);

  return (
    <BaseLayout
      site={site}
      render={render}
      headerActions={slots.headerActions}
      title={entry.title}
      description={entry.summary}
      ogImage={entry.coverImage ?? undefined}
      ogType="article"
      hasMath={entry.features.hasMath}
      wideLayout={true}
    >
      <div class="classic-page-shell classic-show">
        <div class="classic-entry-layout">
          {hasToc ? (
            <div class="classic-toc-spacer" aria-hidden="true" />
          ) : isProtected ? (
            <div class="classic-toc-spacer" data-rin-toc-spacer="" aria-hidden="true" hidden />
          ) : null}

          <Column gap={6} class="classic-wauto" style="min-width: 0;">
            <article class="classic-entry-article">
              {entry.isFallbackLocale ? (
                <div class="classic-entry-notice">
                  {site.t("entry.untranslatedNotice", {
                    requested: LOCALE_LABELS[entry.requestedLocale],
                    resolved: LOCALE_LABELS[entry.locale],
                  })}
                </div>
              ) : null}

              <header>
                <Row gap={2} align="center" wrap class="classic-entry-meta">
                  <Text as="time" size="xs" tone="muted">
                    {site.t("entry.publishedOn")} {publishedDate}
                  </Text>
                  {updatedDate !== publishedDate ? (
                    <Text as="time" size="xs" tone="muted">
                      {site.t("entry.updatedOn")} {updatedDate}
                    </Text>
                  ) : null}
                  {isProtected ? (
                    <span class="classic-entry-protected-badge">
                      <Icon icon={Lock} size={12} />
                      <span>{labels.protectedBadge}</span>
                    </span>
                  ) : (
                    <Text size="xs" tone="muted">
                      {site.t("entry.readingTime", { minutes: entry.readingTimeMinutes })}
                    </Text>
                  )}
                  {entry.category ? (
                    <a
                      href={buildLocalizedPath(
                        `/categories/${entry.category.slug}`,
                        site.locale,
                        site.defaultLocale,
                      )}
                      class="classic-category-badge"
                    >
                      <Icon icon={Folder} size={12} />
                      <span>{entry.category.name}</span>
                    </a>
                  ) : null}
                  {slots.entryMeta}
                  <span
                    class="classic-entry-admin-actions"
                    data-rin-entry-admin-actions=""
                    data-entry-id={String(entry.id)}
                    data-entry-pinned={entry.pinned ? "1" : "0"}
                    data-entry-slug={entry.slug}
                  />
                </Row>

                <h1 class="classic-entry-title">{entry.title}</h1>
              </header>

              {hasToc ? (
                <details class="classic-mobile-toc">
                  <summary>{labels.tocLabel}</summary>
                  <ClassicToc toc={entry.toc} style="margin-top: 0.625rem;" />
                </details>
              ) : isProtected ? (
                <details class="classic-mobile-toc" data-rin-mobile-toc="" hidden>
                  <summary>{labels.tocLabel}</summary>
                  <ul class="classic-toc-list" style="margin-top: 0.625rem;" />
                </details>
              ) : null}

              {entry.aiSummary && site.modules["ai-summary"] ? (
                <aside class="classic-ai-summary">
                  <Row gap={2} align="center" class="classic-ai-summary-head">
                    <Icon icon={Sparkles} size={15} class="classic-ai-summary-icon" />
                    <span class="classic-ai-summary-title">{site.t("entry.aiSummaryTitle")}</span>
                  </Row>
                  <p class="classic-ai-summary-body">{entry.aiSummary}</p>
                </aside>
              ) : isProtected && site.modules["ai-summary"] ? (
                <aside class="classic-ai-summary" data-rin-ai-summary="" hidden>
                  <Row gap={2} align="center" class="classic-ai-summary-head">
                    <Icon icon={Sparkles} size={15} class="classic-ai-summary-icon" />
                    <span class="classic-ai-summary-title">{site.t("entry.aiSummaryTitle")}</span>
                  </Row>
                  <p class="classic-ai-summary-body" />
                </aside>
              ) : null}

              {showCover && entry.coverImage ? (
                <figure class="classic-entry-cover">
                  <RinImage
                    src={entry.coverImage}
                    alt={entry.title}
                    size="lg"
                    sizes="(max-width: 768px) 100vw, 840px"
                    loading="eager"
                  />
                </figure>
              ) : null}

              {slots.beforeContent ? (
                <div class="classic-before-content">{slots.beforeContent}</div>
              ) : null}

              {isProtected ? (
                <div
                  class="classic-entry-lock"
                  data-rin-island="entry-unlock"
                  data-hydrate="load"
                  data-slug={entry.slug}
                  data-locale={site.locale}
                >
                  <div class="classic-entry-lock-icon" aria-hidden="true">
                    <Icon icon={Lock} size={22} />
                  </div>
                  <h2 class="classic-entry-lock-title">{labels.protectedTitle}</h2>
                  <p class="classic-entry-lock-desc">{labels.protectedDesc}</p>
                  {entry.passwordHint ? (
                    <p class="classic-entry-lock-hint">
                      <span class="classic-entry-lock-hint-label">{labels.passwordHintLabel}</span>
                      <span>{entry.passwordHint}</span>
                    </p>
                  ) : null}
                  <form class="classic-entry-lock-form" data-rin-unlock-form="">
                    <input
                      type="password"
                      class="classic-entry-lock-input"
                      autocomplete="current-password"
                      placeholder={labels.passwordPlaceholder}
                      aria-label={labels.passwordPlaceholder}
                      required
                    />
                    <button type="submit" class="classic-pill-btn classic-entry-lock-btn">
                      {labels.unlockButton}
                    </button>
                  </form>
                  <p
                    class="classic-entry-lock-error"
                    data-rin-unlock-error=""
                    role="alert"
                    hidden
                  />
                </div>
              ) : (
                <div class="rin-prose classic-prose" style="margin-top: 1rem;">
                  <RawHtml html={entry.renderedHtml} />
                </div>
              )}

              {slots.afterProse ? <div class="classic-after-prose">{slots.afterProse}</div> : null}

              <Column as="footer" gap={2} style="margin-top: 1.5rem;">
                {entry.tags.length > 0 ? (
                  <Row gap={2} wrap>
                    {entry.tags.map((tag) => (
                      <a
                        href={buildLocalizedPath(
                          `/tags/${tag.slug}`,
                          site.locale,
                          site.defaultLocale,
                        )}
                        class="classic-tag-link"
                      >
                        <Text size="xs" tone="muted">
                          <span class="classic-tag-hash">#</span>
                          {tag.name}
                        </Text>
                      </a>
                    ))}
                  </Row>
                ) : null}

                <Row gap={2} align="center">
                  <Avatar
                    src={entry.author.avatarUrl}
                    alt={entry.author.displayName}
                    name={entry.author.displayName}
                    size="md"
                  />
                  <Text size="sm" tone="muted" truncate>
                    {entry.author.displayName}
                  </Text>
                </Row>
              </Column>
            </article>

            {slots.afterContent ? <div class="classic-panel">{slots.afterContent}</div> : null}
          </Column>

          {hasToc ? (
            <aside class="classic-desktop-toc" id="rin-toc" aria-label={labels.tocLabel}>
              <Text as="h2" size="lg" weight="bold" class="classic-toc-heading">
                {labels.tocLabel}
              </Text>
              <ClassicToc toc={entry.toc} defaultOpenFirst />
            </aside>
          ) : isProtected ? (
            <aside class="classic-desktop-toc" id="rin-toc" aria-label={labels.tocLabel} hidden>
              <Text as="h2" size="lg" weight="bold" class="classic-toc-heading">
                {labels.tocLabel}
              </Text>
              <ul class="classic-toc-list" />
            </aside>
          ) : null}
        </div>
      </div>
    </BaseLayout>
  );
}
