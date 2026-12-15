/** @jsxImportSource hono/jsx */
import type { CommentDTO } from "@rin/contracts/lite";
import type { TranslateFn } from "@rin/i18n/async";
import { RawHtml } from "@rin/theme-sdk";

export type PublicComment = CommentDTO & { renderedHtml?: string };

interface Props {
  comment: PublicComment;
  childrenByParent: Map<number, PublicComment[]>;
  depth: number;
  t: TranslateFn;
  visitedIds: ReadonlySet<number>;
}

async function CommentHtml({ html }: { html: string }) {
  const { sanitizeRenderedHtml } = await import("@rin/markdown/edge");
  return <RawHtml html={sanitizeRenderedHtml(html)} />;
}

export function CommentThread({ comment, childrenByParent, depth, t, visitedIds }: Props) {
  const nextVisited = new Set(visitedIds).add(comment.id);
  const children = depth < 6 ? (childrenByParent.get(comment.id) ?? []) : [];
  const replies = children.filter((child) => !nextVisited.has(child.id));
  const website = comment.authorWebsite;
  return (
    <li id={`comment-${comment.id}`} class="list-none">
      <article class="rounded-[var(--rin-radius-md)] border border-[var(--rin-border)] bg-[var(--rin-surface)] p-4">
        <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div class="flex items-center gap-2 font-medium text-[var(--rin-text)]">
            {website && /^https?:\/\//i.test(website) ? (
              <a href={website} target="_blank" rel="noopener noreferrer" class="hover:underline">
                {comment.authorName}
              </a>
            ) : (
              <span>{comment.authorName}</span>
            )}
            {comment.isRegisteredUser && (
              <span class="inline-flex items-center rounded-[var(--rin-radius-sm)] bg-[var(--rin-accent)]/10 px-1.5 py-0.5 text-[11px] font-medium text-[var(--rin-accent)]">
                {t("comments.authorBadge")}
              </span>
            )}
          </div>
          <div class="flex items-center gap-3 text-[var(--rin-text-muted)]">
            <time datetime={comment.createdAt}>
              {comment.createdAt.slice(0, 16).replace("T", " ")}
            </time>
            <button
              type="button"
              class="inline-flex items-center gap-1 hover:text-[var(--rin-text)] transition-colors cursor-pointer"
              data-rin-comment-reply-id={comment.id}
              data-rin-comment-reply-name={comment.authorName}
            >
              {t("comments.reply")}
            </button>
          </div>
        </div>
        {comment.renderedHtml ? (
          <div class="mt-2 text-sm text-[var(--rin-text)] break-words">
            <CommentHtml html={comment.renderedHtml} />
          </div>
        ) : (
          <p class="mt-2 text-sm text-[var(--rin-text)] whitespace-pre-wrap break-words">
            {comment.content}
          </p>
        )}
      </article>
      {replies.length > 0 && (
        <ol class="mt-3 pl-4 border-l-2 border-[var(--rin-border)] space-y-3">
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
        </ol>
      )}
    </li>
  );
}
