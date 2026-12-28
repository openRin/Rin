/** @jsxImportSource @openrin/jsx */
import type { CommentDTO } from "@openrin/blog-core/contracts";
import { resolveEffectiveTimeZone, type SupportedLocale } from "@openrin/contracts/lite";
import type { TranslateFn } from "@openrin/i18n/async";
import type { SsrNode } from "@openrin/jsx";
import { Column, Icon, Row, Text } from "@openrin/ui/ssr";
import { ArrowDownWideNarrow, MessageSquare, PenLine } from "lucide";
import { CommentThread } from "./CommentThread.tsx";

interface Props {
  entryId: number;
  comments: CommentDTO[];
  locale: SupportedLocale;
  timezone?: string;
  turnstileSiteKey?: string;
  imagesEnabled?: boolean;
  imageMaxCount?: number;
  imageMaxSizeKb?: number;
  t: TranslateFn;
  renderIsland: (options: {
    name: string;
    props: Record<string, unknown>;
    hydrate?: "load" | "idle" | "visible";
    fallback?: SsrNode;
  }) => SsrNode;
}

export function StaticComments({
  entryId,
  comments,
  locale,
  timezone,
  turnstileSiteKey,
  imagesEnabled,
  imageMaxCount,
  imageMaxSizeKb,
  t,
  renderIsland,
}: Props) {
  const effectiveTimezone = resolveEffectiveTimeZone(timezone, locale);
  const byId = new Map<number, CommentDTO>();
  for (const comment of comments) {
    byId.set(comment.id, comment);
  }

  const childrenByParent = new Map<number, CommentDTO[]>();
  const roots: CommentDTO[] = [];
  for (const comment of comments) {
    const { parentId } = comment;
    if (parentId === null || !byId.has(parentId)) {
      roots.push(comment);
    } else {
      const children = childrenByParent.get(parentId) ?? [];
      children.push(comment);
      childrenByParent.set(parentId, children);
    }
  }

  roots.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id);

  const emptyVisited = new Set<number>();
  return (
    <div class="rin-comments-wrap">
      <Column
        as="section"
        id="comments"
        gap={4}
        data-rin-comments-root=""
        data-rin-timezone={effectiveTimezone}
      >
        <Row gap={3} align="center" justify="between" data-rin-comments-heading="">
          <Row gap={2} align="center">
            <Icon icon={MessageSquare} size={16} class="rin-comments-heading-icon" />
            <h2 class="rin-comments-heading-title">
              {t("comments.title")} (<span data-rin-comments-count="">{comments.length}</span>)
            </h2>
          </Row>
          <Row gap={2} align="center">
            {roots.length > 1 && (
              <button
                type="button"
                class="rin-button rin-comments-sort-btn"
                data-variant="ghost"
                data-size="sm"
                data-rin-comments-sort-btn=""
                data-sort="newest"
                data-rin-island-trigger="Comments"
                aria-label={`${t("comments.sortToggleLabel")}: ${t("comments.sortNewest")}`}
              >
                <Icon icon={ArrowDownWideNarrow} size={14} />
                <span>{t("comments.sortNewest")}</span>
              </button>
            )}
            <button
              type="button"
              class="rin-button"
              data-variant="secondary"
              data-size="sm"
              data-rin-new-comment=""
              data-rin-island-trigger="Comments"
            >
              <Icon icon={PenLine} size={14} />
              <span>{t("comments.write")}</span>
            </button>
          </Row>
        </Row>

        {roots.length === 0 ? (
          <Text as="p" size="xs" tone="muted" data-rin-comments-empty="">
            {t("comments.empty")}
          </Text>
        ) : (
          <ol data-rin-static-comments="" data-rin-comment-sort="newest" class="rin-comment-list">
            {roots.map((comment) => (
              <CommentThread
                key={comment.id}
                comment={comment}
                byId={byId}
                childrenByParent={childrenByParent}
                depth={0}
                timezone={effectiveTimezone}
                t={t}
                visitedIds={emptyVisited}
              />
            ))}
          </ol>
        )}
      </Column>

      {renderIsland({
        name: "Comments",
        hydrate: "idle",
        props: {
          entryId,
          locale,
          turnstileSiteKey: turnstileSiteKey ?? "",
          ...(imagesEnabled
            ? {
                imagesEnabled: true,
                ...(typeof imageMaxCount === "number" ? { imageMaxCount } : {}),
                ...(typeof imageMaxSizeKb === "number" ? { imageMaxSizeKb } : {}),
              }
            : {}),
        },
      })}
    </div>
  );
}
