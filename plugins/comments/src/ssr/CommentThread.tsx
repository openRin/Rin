/** @jsxImportSource @openrin/jsx */
import type { CommentDTO } from "@openrin/blog-core/contracts";
import type { TranslateFn } from "@openrin/i18n/async";
import { Avatar, Surface } from "@openrin/theme-sdk";
import { Badge, Column, Icon, Row, Text } from "@openrin/ui/ssr";
import { Reply } from "lucide";

interface Props {
  comment: CommentDTO;
  byId: ReadonlyMap<number, CommentDTO>;
  childrenByParent: ReadonlyMap<number, CommentDTO[]>;
  depth: number;
  t: TranslateFn;
  visitedIds: ReadonlySet<number>;
}

export function CommentThread({ comment, byId, childrenByParent, depth, t, visitedIds }: Props) {
  const nextVisited = new Set(visitedIds).add(comment.id);
  const children = depth < 6 ? (childrenByParent.get(comment.id) ?? []) : [];
  const replies = children.filter((child) => !nextVisited.has(child.id));
  const parentComment = comment.parentId !== null ? byId.get(comment.parentId) : undefined;
  const website = comment.authorWebsite;
  const isReply = depth >= 1;
  const replyListClass = isReply
    ? "rin-comment-replies rin-comment-replies-flat"
    : "rin-comment-replies";
  const itemClass = isReply ? "rin-comment-item rin-comment-reply-item" : "rin-comment-item";

  const content = (
    <Column gap={2}>
      <Row gap={2} align="center" justify="between" wrap>
        <Row gap={2} align="center">
          <Avatar
            src={comment.authorAvatar ?? undefined}
            name={comment.authorName}
            size="sm"
            data-rin-comment-avatar=""
          />
          <Row gap={2} align="center">
            {website && /^https?:\/\//i.test(website) ? (
              <a
                href={website}
                target="_blank"
                rel="noopener noreferrer"
                class="rin-comment-author-link"
              >
                <Text size="xs" weight="medium" truncate>
                  {comment.authorName}
                </Text>
              </a>
            ) : (
              <Text size="xs" weight="medium" truncate>
                {comment.authorName}
              </Text>
            )}
            {comment.isRegisteredUser && <Badge tone="accent">{t("comments.authorBadge")}</Badge>}
          </Row>
        </Row>

        <Row gap={3} align="center">
          <Text as="time" size="xs" tone="muted">
            {comment.createdAt.slice(0, 16).replace("T", " ")}
          </Text>
          <button
            type="button"
            data-rin-comment-reply-btn=""
            class="rin-comment-reply-btn"
            data-rin-comment-reply-id={comment.id}
            data-rin-comment-reply-name={comment.authorName}
            data-rin-island-trigger="Comments"
          >
            <Icon icon={Reply} size={12} />
            <Text size="xs" tone="muted">
              {t("comments.reply")}
            </Text>
          </button>
        </Row>
      </Row>

      {depth >= 2 && parentComment && (
        <a href={`#comment-${parentComment.id}`} class="rin-comment-parent-link">
          {t("comments.repliedTo", { name: parentComment.authorName })}
        </a>
      )}

      <Text as="p" size="sm" class="rin-comment-body" data-rin-comment-body="">
        {comment.content}
      </Text>
    </Column>
  );

  const replyList =
    replies.length > 0 ? (
      <Column as="ol" gap={3} data-rin-comment-replies="" class={replyListClass}>
        {replies.map((reply) => (
          <CommentThread
            key={reply.id}
            comment={reply}
            byId={byId}
            childrenByParent={childrenByParent}
            depth={depth + 1}
            t={t}
            visitedIds={nextVisited}
          />
        ))}
      </Column>
    ) : null;

  return (
    <li id={`comment-${comment.id}`} data-rin-comment-item="" class={itemClass}>
      {isReply ? (
        <>
          <article class="rin-comment-reply">{content}</article>
          {replyList}
        </>
      ) : (
        <Surface as="article" variant="bordered" padding="sm" class="rin-comment-card">
          {content}
          {replyList}
        </Surface>
      )}
    </li>
  );
}
