/** @jsxImportSource hono/jsx */
import type { CommentDTO } from "@rin/contracts/lite";
import type { TranslateFn } from "@rin/i18n/async";
import { Avatar, Badge, Column, Icon, Row, Surface, Text } from "@rin/theme-sdk";
import { Reply } from "lucide";

interface Props {
  comment: CommentDTO;
  childrenByParent: Map<number, CommentDTO[]>;
  depth: number;
  t: TranslateFn;
  visitedIds: ReadonlySet<number>;
}

export function CommentThread({ comment, childrenByParent, depth, t, visitedIds }: Props) {
  const nextVisited = new Set(visitedIds).add(comment.id);
  const children = depth < 6 ? (childrenByParent.get(comment.id) ?? []) : [];
  const replies = children.filter((child) => !nextVisited.has(child.id));
  const website = comment.authorWebsite;

  return (
    <li id={`comment-${comment.id}`} data-rin-comment-item="" class="rin-comment-item">
      <Surface as="article" variant="bordered" padding="sm">
        <Column gap={2}>
          <Row gap={2} align="center" justify="between" wrap>
            <Row gap={2} align="center">
              <Avatar name={comment.authorName} size="sm" data-rin-comment-avatar="" />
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
                {comment.isRegisteredUser && (
                  <Badge tone="accent">{t("comments.authorBadge")}</Badge>
                )}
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
              >
                <Icon icon={Reply} size={12} />
                <Text size="xs" tone="muted">
                  {t("comments.reply")}
                </Text>
              </button>
            </Row>
          </Row>

          <Text as="p" size="sm" class="rin-comment-body" data-rin-comment-body="">
            {comment.content}
          </Text>
        </Column>
      </Surface>

      {replies.length > 0 && (
        <Column as="ol" gap={3} data-rin-comment-replies="" class="rin-comment-replies">
          {replies.map((reply) => (
            <CommentThread
              key={reply.id}
              comment={reply}
              childrenByParent={childrenByParent}
              depth={depth + 1}
              t={t}
              visitedIds={nextVisited}
            />
          ))}
        </Column>
      )}
    </li>
  );
}
