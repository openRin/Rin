/** @jsxImportSource hono/jsx */
import type { CommentDTO, SupportedLocale } from "@rin/contracts/lite";
import type { TranslateFn } from "@rin/i18n/async";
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
    <section id="comments" data-rin-comments-root="" class="space-y-6">
      <div data-rin-comments-heading="" class="flex items-center gap-2">
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          class="text-[var(--rin-text-muted)]"
          aria-hidden="true"
        >
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
        </svg>
        <h2 class="text-base font-semibold text-[var(--rin-text)]">
          {t("comments.title")} (<span data-rin-comments-count="">{comments.length}</span>)
        </h2>
      </div>
      {renderIsland({ name: "Comments", hydrate: "visible", props: { entryId, locale } })}
      {roots.length === 0 ? (
        <p data-rin-comments-empty="" class="text-xs text-[var(--rin-text-muted)]">
          {t("comments.empty")}
        </p>
      ) : (
        <ol data-rin-static-comments="" class="space-y-4">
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
        </ol>
      )}
    </section>
  );
}
