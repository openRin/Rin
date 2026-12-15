/** @jsxImportSource hono/jsx */
import type { CommentDTO, SupportedLocale } from "@rin/contracts/lite";
import type { TranslateFn } from "@rin/i18n/async";
import { Column, Icon, Row, Text } from "@rin/theme-sdk";
import { MessageSquare } from "lucide";
import type { createIslandTracker } from "../island.tsx";
import { CommentThread } from "./CommentThread.tsx";

interface Props {
  entryId: number;
  comments: CommentDTO[];
  locale: SupportedLocale;
  t: TranslateFn;
  renderIsland: ReturnType<typeof createIslandTracker>["renderIsland"];
}

export function StaticComments({ entryId, comments, locale, t, renderIsland }: Props) {
  const ids = new Set(comments.map((comment) => comment.id));
  const childrenByParent = new Map<number, CommentDTO[]>();
  const roots: CommentDTO[] = [];
  for (const comment of comments) {
    const { parentId } = comment;
    if (parentId === null || !ids.has(parentId)) {
      roots.push(comment);
    } else {
      const children = childrenByParent.get(parentId) ?? [];
      children.push(comment);
      childrenByParent.set(parentId, children);
    }
  }

  return (
    <Column as="section" id="comments" gap={6} data-rin-comments-root="">
      <Row gap={2} align="center" data-rin-comments-heading="">
        <Icon icon={MessageSquare} size={16} />
        <Text as="h2" size="md" weight="semibold">
          {t("comments.title")} (<span data-rin-comments-count="">{comments.length}</span>)
        </Text>
      </Row>
      {renderIsland({ name: "Comments", hydrate: "visible", props: { entryId, locale } })}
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
