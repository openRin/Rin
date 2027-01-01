import { el, lucideSvg } from "@openrin/ui/dom";
import { X } from "lucide";
import { viewportHeight } from "./comment-drawer-dom.ts";

export interface CommentPopoverOptions {
  title: string;
  closeLabel: string;
  body: HTMLElement;
  onClose?: () => void;
}

export interface CommentPopoverHandle {
  readonly element: HTMLElement;
  open: (anchor: HTMLElement) => void;
  close: (opts?: { restoreFocus?: boolean }) => void;
  isOpen: () => boolean;
  getAnchor: () => HTMLElement | null;
  setTitle: (title: string) => void;
  reposition: () => void;
  destroy: () => void;
}

const POPOVER_MARGIN = 12;
const POPOVER_OFFSET = 8;

export function createCommentPopover(options: CommentPopoverOptions): CommentPopoverHandle {
  let openState = false;
  let activeAnchor: HTMLElement | null = null;
  let activeScrollContainer: HTMLElement | null = null;
  let listenersBound = false;
  const resizeObserver =
    typeof ResizeObserver === "function"
      ? new ResizeObserver(() => {
          if (openState) reposition();
        })
      : null;

  const titleEl = el("h3", { class: "rin-comment-popover-title" }, options.title);
  const closeBtn = el(
    "button",
    { type: "button", class: "rin-comment-popover-close", "aria-label": options.closeLabel },
    lucideSvg(X, 15),
  );
  const panel = el(
    "div",
    { class: "rin-comment-popover", role: "dialog", "aria-modal": "false", hidden: true },
    el("div", { class: "rin-comment-popover-header" }, titleEl, closeBtn),
    el("div", { class: "rin-comment-popover-body" }, options.body),
  );
  panel.hidden = true;

  const setAnchorExpanded = (anchor: HTMLElement | null, expanded: boolean) =>
    anchor?.setAttribute("aria-expanded", String(expanded));

  function reposition(): void {
    if (!openState || !activeAnchor) return;
    const rect = activeAnchor.getBoundingClientRect();
    const viewportW = document.documentElement.clientWidth || window.innerWidth || 0;
    const viewportH = viewportHeight();
    const popW = panel.offsetWidth || Math.min(416, Math.max(240, viewportW - POPOVER_MARGIN * 2));
    const popH = panel.offsetHeight || 280;

    const maxLeft = Math.max(POPOVER_MARGIN, viewportW - popW - POPOVER_MARGIN);
    const left = Math.min(Math.max(rect.right - popW, POPOVER_MARGIN), maxLeft);
    const spaceBelow = viewportH - rect.bottom - POPOVER_OFFSET - POPOVER_MARGIN;
    const spaceAbove = rect.top - POPOVER_OFFSET - POPOVER_MARGIN;
    const placeAbove = spaceBelow < popH && spaceAbove > spaceBelow;
    const maxTop = Math.max(POPOVER_MARGIN, viewportH - popH - POPOVER_MARGIN);
    const top = placeAbove
      ? Math.max(POPOVER_MARGIN, rect.top - popH - POPOVER_OFFSET)
      : Math.min(Math.max(POPOVER_MARGIN, rect.bottom + POPOVER_OFFSET), maxTop);

    panel.dataset.placement = placeAbove ? "top" : "bottom";
    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
  }

  function onDocumentClick(event: Event): void {
    const target = event.target as HTMLElement | null;
    const insidePath =
      typeof event.composedPath === "function" && event.composedPath().includes(panel);
    if (
      !openState ||
      !target ||
      insidePath ||
      panel.contains(target) ||
      target.closest?.("[data-rin-new-comment], [data-rin-comment-reply-id]")
    ) {
      return;
    }
    close({ restoreFocus: false });
  }

  function onDocumentKeydown(event: Event): void {
    const keyEvent = event as KeyboardEvent;
    if (!openState || keyEvent.key !== "Escape") return;
    keyEvent.preventDefault();
    keyEvent.stopImmediatePropagation?.();
    close({ restoreFocus: true });
  }

  function onScroll(): void {
    if (!openState || !activeAnchor) return;
    if (activeScrollContainer) {
      const aRect = activeAnchor.getBoundingClientRect();
      const cRect = activeScrollContainer.getBoundingClientRect();
      if (aRect.bottom < cRect.top || aRect.top > cRect.bottom) {
        close({ restoreFocus: false });
        return;
      }
    }
    reposition();
  }

  function toggleGlobalListeners(on: boolean): void {
    if (listenersBound === on) return;
    listenersBound = on;
    const docMethod = on ? "addEventListener" : "removeEventListener";
    const winMethod = on ? "addEventListener" : "removeEventListener";
    document[docMethod]("click", onDocumentClick);
    document[docMethod]("keydown", onDocumentKeydown);
    window[winMethod]("resize", reposition);
    if (on) window.addEventListener("scroll", onScroll, { passive: true });
    else window.removeEventListener("scroll", onScroll);
  }

  function bindScrollContainer(next: HTMLElement | null): void {
    if (activeScrollContainer === next) return;
    activeScrollContainer?.removeEventListener("scroll", onScroll);
    activeScrollContainer = next;
    activeScrollContainer?.addEventListener("scroll", onScroll, { passive: true });
  }

  function open(anchor: HTMLElement): void {
    if (!panel.isConnected) document.body.appendChild(panel);
    if (activeAnchor && activeAnchor !== anchor) setAnchorExpanded(activeAnchor, false);
    activeAnchor = anchor;
    setAnchorExpanded(anchor, true);
    panel.hidden = false;
    panel.dataset.open = "true";
    openState = true;
    toggleGlobalListeners(true);
    resizeObserver?.observe(panel);
    bindScrollContainer(anchor.closest?.(".rin-comments-drawer-body") as HTMLElement | null);
    reposition();
  }

  function close(opts?: { restoreFocus?: boolean }): void {
    if (!openState) return;
    const prevAnchor = activeAnchor;
    openState = false;
    panel.hidden = true;
    delete panel.dataset.open;
    setAnchorExpanded(prevAnchor, false);
    activeAnchor = null;
    resizeObserver?.disconnect();
    bindScrollContainer(null);
    toggleGlobalListeners(false);
    options.onClose?.();
    if (opts?.restoreFocus) prevAnchor?.focus?.();
  }

  closeBtn.addEventListener("click", () => close({ restoreFocus: true }));

  return {
    element: panel,
    open,
    close,
    isOpen: () => openState,
    getAnchor: () => activeAnchor,
    setTitle: (title: string) => {
      titleEl.textContent = title;
    },
    reposition,
    destroy: () => {
      close({ restoreFocus: false });
      panel.remove();
    },
  };
}
