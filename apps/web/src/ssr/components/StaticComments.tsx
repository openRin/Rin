/** @jsxImportSource hono/jsx */
import type { CommentDTO, SupportedLocale } from "@rin/contracts/lite";
import type { TranslateFn } from "@rin/i18n/async";
import { Column, Icon, Row, Text } from "@rin/theme-sdk";
import { MessageSquare, PenLine } from "lucide";
import type { createIslandTracker } from "../island.tsx";
import { CommentThread } from "./CommentThread.tsx";

interface Props {
  entryId: number;
  comments: CommentDTO[];
  locale: SupportedLocale;
  turnstileSiteKey?: string;
  t: TranslateFn;
  renderIsland: ReturnType<typeof createIslandTracker>["renderIsland"];
}

export function StaticComments({
  entryId,
  comments,
  locale,
  turnstileSiteKey,
  t,
  renderIsland,
}: Props) {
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

  return (
    <Column as="section" id="comments" gap={5} data-rin-comments-root="">
      <Row gap={3} align="center" justify="between" data-rin-comments-heading="">
        <Row gap={2} align="center">
          <Icon icon={MessageSquare} size={16} />
          <Text as="h2" size="md" weight="semibold">
            {t("comments.title")} (<span data-rin-comments-count="">{comments.length}</span>)
          </Text>
        </Row>
        <button type="button" class="rin-btn rin-btn-secondary rin-btn-sm" data-rin-new-comment="">
          <Icon icon={PenLine} size={14} />
          <span>{t("comments.write")}</span>
        </button>
      </Row>

      {renderIsland({
        name: "Comments",
        hydrate: "visible",
        props: { entryId, locale, turnstileSiteKey: turnstileSiteKey ?? "" },
      })}

      {roots.length === 0 ? (
        <Text as="p" size="xs" tone="muted" data-rin-comments-empty="">
          {t("comments.empty")}
        </Text>
      ) : (
        <Column as="ol" gap={4} data-rin-static-comments="" class="rin-comment-list">
          {roots.map((comment) => (
            <CommentThread
              key={comment.id}
              comment={comment}
              byId={byId}
              childrenByParent={childrenByParent}
              depth={0}
              t={t}
              visitedIds={new Set<number>()}
            />
          ))}
        </Column>
      )}
    </Column>
  );
}
