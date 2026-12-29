/** @jsxImportSource @openrin/jsx */
import type { CommentDTO } from "@openrin/blog-core/contracts";
import { formatDateTimeInTz } from "@openrin/blog-core/format-time";
import type { TranslateFn } from "@openrin/i18n/async";
import { Avatar } from "@openrin/theme-sdk";
import { Badge, Column, Icon, Text } from "@openrin/ui/ssr";
import { Reply } from "lucide";

interface Props {
  comment: CommentDTO;
  byId: ReadonlyMap<number, CommentDTO>;
  childrenByParent: ReadonlyMap<number, CommentDTO[]>;
  depth: number;
  timezone?: string;
  t: TranslateFn;
  visitedIds: ReadonlySet<number>;
}

export function CommentThread({
  comment,
  byId,
  childrenByParent,
  depth,
  timezone = "UTC",
  t,
  visitedIds,
}: Props) {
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

  const authorName = (
    <Text size="sm" weight="semibold" truncate class="rin-comment-author-name">
      {comment.authorName}
    </Text>
  );
  const content = (
    <Column gap={2} data-rin-comment-content="">
      <div class="rin-comment-header">
        <div class="rin-comment-header-main">
          <Avatar
            src={comment.authorAvatar ?? undefined}
            name={comment.authorName}
            size="sm"
            data-rin-comment-avatar=""
          />
          <div class="rin-comment-author-meta">
            {website && /^https?:\/\//i.test(website) ? (
              <a
                href={website}
                target="_blank"
                rel="noopener noreferrer"
                class="rin-comment-author-link"
              >
                {authorName}
              </a>
            ) : (
              authorName
            )}
            {comment.isRegisteredUser && <Badge tone="accent">{t("comments.authorBadge")}</Badge>}
            {depth >= 2 && parentComment && (
              <a
                href={`#comment-${parentComment.id}`}
                class="rin-comment-parent-link"
                data-rin-island-trigger="Comments"
              >
                {t("comments.repliedTo", { name: parentComment.authorName })}
              </a>
            )}
            <time
              class="rin-text rin-comment-time"
              data-tone="muted"
              data-size="xs"
              datetime={comment.createdAt}
            >
              {formatDateTimeInTz(comment.createdAt, timezone)}
            </time>
          </div>
        </div>

        <div class="rin-comment-header-actions">
          <button
            type="button"
            data-rin-comment-reply-btn=""
            class="rin-comment-reply-btn"
            data-rin-comment-reply-id={comment.id}
            data-rin-comment-reply-name={comment.authorName}
            data-rin-island-trigger="Comments"
          >
            <Icon icon={Reply} size={12} class="rin-comment-reply-icon" />
            <span>{t("comments.reply")}</span>
          </button>
        </div>
      </div>

      <p class="rin-comment-body" data-rin-comment-body="">
        {comment.content}
      </p>
      {comment.images && comment.images.length > 0 && (
        <div class="rin-comment-images" data-rin-comment-images="" data-rin-lightbox-group="">
          {comment.images.map((img, idx) => (
            <button
              key={img.id}
              type="button"
              class="rin-comment-image-btn"
              aria-label={t("comments.imageAlt", { index: idx + 1 })}
            >
              <img
                class="rin-comment-image"
                src={img.url}
                alt={t("comments.imageAlt", { index: idx + 1 })}
                loading="lazy"
                decoding="async"
                width={img.width}
                height={img.height}
                data-rin-lightbox-target=""
              />
            </button>
          ))}
        </div>
      )}
      {comment.meta && comment.meta.length > 0 && (
        <div class="rin-comment-meta-list" data-rin-comment-meta="">
          {comment.meta.map((item, idx) => (
            <span
              key={item.key ? `${item.key}-${idx}` : idx}
              class="rin-comment-meta-item"
              data-rin-comment-meta-key={item.key}
              title={item.title}
            >
              {item.label}
            </span>
          ))}
        </div>
      )}
    </Column>
  );

  const replyList =
    replies.length > 0 ? (
      <ol data-rin-comment-replies="" class={replyListClass}>
        {replies.map((reply) => (
          <CommentThread
            key={reply.id}
            comment={reply}
            byId={byId}
            childrenByParent={childrenByParent}
            depth={depth + 1}
            timezone={timezone}
            t={t}
            visitedIds={nextVisited}
          />
        ))}
      </ol>
    ) : null;

  return (
    <li
      id={`comment-${comment.id}`}
      data-rin-comment-item=""
      data-rin-comment-time={comment.createdAt}
      data-rin-comment-id={comment.id}
      class={itemClass}
    >
      {isReply ? (
        <>
          <article class="rin-comment-reply">{content}</article>
          {replyList}
        </>
      ) : (
        <article class="rin-comment-card">
          {content}
          {replyList}
        </article>
      )}
    </li>
  );
}
