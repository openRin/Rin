/** @jsxImportSource hono/jsx */
import type { CommentDTO } from "@rin/contracts/lite";
import type { TranslateFn } from "@rin/i18n/async";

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
  const initial = (comment.authorName.trim().slice(0, 1) || "?").toUpperCase();

  return (
    <li id={`comment-${comment.id}`} data-rin-comment-item="" class="list-none">
      <article class="rounded-xl border border-[var(--rin-border)] bg-[var(--rin-surface)] p-4 transition-colors">
        <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div class="flex items-center gap-2.5 min-w-0">
            <span
              data-rin-comment-avatar=""
              class="h-6 w-6 rounded-full bg-[var(--rin-surface-muted)] text-[11px] font-semibold text-[var(--rin-text-muted)] flex items-center justify-center shrink-0"
              aria-hidden="true"
            >
              {initial}
            </span>
            <div class="flex items-center gap-2 font-medium text-[var(--rin-text)] truncate">
              {website && /^https?:\/\//i.test(website) ? (
                <a
                  href={website}
                  target="_blank"
                  rel="noopener noreferrer"
                  class="hover:text-[var(--rin-accent)] hover:underline truncate"
                >
                  {comment.authorName}
                </a>
              ) : (
                <span class="truncate">{comment.authorName}</span>
              )}
              {comment.isRegisteredUser && (
                <span class="inline-flex items-center rounded-md bg-[var(--rin-accent)]/10 px-1.5 py-0.5 text-[11px] font-medium text-[var(--rin-accent)] shrink-0">
                  {t("comments.authorBadge")}
                </span>
              )}
            </div>
          </div>

          <div class="flex items-center gap-3 text-[var(--rin-text-muted)] shrink-0">
            <time datetime={comment.createdAt}>
              {comment.createdAt.slice(0, 16).replace("T", " ")}
            </time>
            <button
              type="button"
              data-rin-comment-reply-btn=""
              class="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-[var(--rin-surface-muted)] hover:text-[var(--rin-text)] transition-colors cursor-pointer"
              data-rin-comment-reply-id={comment.id}
              data-rin-comment-reply-name={comment.authorName}
            >
              <svg
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <polyline points="9 17 4 12 9 7" />
                <path d="M20 18v-2a4 4 0 0 0-4-4H4" />
              </svg>
              <span>{t("comments.reply")}</span>
            </button>
          </div>
        </div>

        <p
          data-rin-comment-body=""
          class="mt-2.5 pl-8.5 text-sm leading-relaxed text-[var(--rin-text)] whitespace-pre-wrap break-words"
        >
          {comment.content}
        </p>
      </article>

      {replies.length > 0 && (
        <ol
          data-rin-comment-replies=""
          class="mt-3 pl-4 sm:pl-5 border-l border-[var(--rin-border)] space-y-3"
        >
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
