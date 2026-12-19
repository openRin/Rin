const HIGHLIGHT_MS = 2400;

export function createCommentHighlighter(): {
  scrollAndHighlight: (commentId: number, updateHash?: boolean) => void;
} {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let activeEl: HTMLElement | null = null;

  function scrollAndHighlight(commentId: number, updateHash = true): void {
    const item = document.getElementById(`comment-${commentId}`);
    if (!item) return;
    const target =
      item.querySelector<HTMLElement>(":scope > article > [data-rin-comment-content]") ??
      item.querySelector<HTMLElement>("[data-rin-comment-content]") ??
      item.querySelector<HTMLElement>(":scope > article") ??
      item;
    target.scrollIntoView({ behavior: "smooth", block: "center" });
    if (timer) clearTimeout(timer);
    if (activeEl) activeEl.classList.remove("is-highlighted");
    target.classList.remove("is-highlighted");
    void target.offsetWidth;
    target.classList.add("is-highlighted");
    activeEl = target;
    timer = setTimeout(() => {
      target.classList.remove("is-highlighted");
      if (activeEl === target) activeEl = null;
      timer = null;
    }, HIGHLIGHT_MS);
    if (updateHash) {
      try {
        history.replaceState(null, "", `#comment-${commentId}`);
      } catch {
        // Ignore history restrictions
      }
    }
  }

  return { scrollAndHighlight };
}

export function bindCommentsDelegation(handlers: {
  onParentLink: (commentId: number) => void;
  onNewComment: (anchor: HTMLElement) => void;
  onReply: (anchor: HTMLElement, target: { id: number; authorName: string }) => void;
  onToggleSort?: (btn: HTMLElement) => void;
}): void {
  document.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;
    const parentLink = target.closest<HTMLAnchorElement>(
      'a.rin-comment-parent-link[href^="#comment-"]',
    );
    if (parentLink) {
      const id = Number.parseInt((parentLink.getAttribute("href") ?? "").slice(9), 10);
      if (Number.isFinite(id)) {
        event.preventDefault();
        handlers.onParentLink(id);
      }
      return;
    }
    const sortBtn = target.closest<HTMLElement>("[data-rin-comments-sort-btn]");
    if (sortBtn) {
      handlers.onToggleSort?.(sortBtn);
      return;
    }
    const newBtn = target.closest<HTMLElement>("[data-rin-new-comment]");
    if (newBtn) {
      handlers.onNewComment(newBtn);
      return;
    }
    const replyBtn = target.closest<HTMLElement>("[data-rin-comment-reply-id]");
    if (!replyBtn) return;
    const parsedId = Number.parseInt(replyBtn.dataset.rinCommentReplyId ?? "", 10);
    if (Number.isFinite(parsedId)) {
      handlers.onReply(replyBtn, {
        id: parsedId,
        authorName: replyBtn.dataset.rinCommentReplyName ?? "",
      });
    }
  });
}
