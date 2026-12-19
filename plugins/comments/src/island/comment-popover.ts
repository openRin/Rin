import { el, lucideSvg } from "@openrin/ui/dom";
import { X } from "lucide";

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

  const titleEl = el("h3", { class: "rin-comment-popover-title" }, options.title);
  const closeBtn = el(
    "button",
    {
      type: "button",
      class: "rin-comment-popover-close",
      "aria-label": options.closeLabel,
    },
    lucideSvg(X, 15),
  );
  const header = el("div", { class: "rin-comment-popover-header" }, titleEl, closeBtn);
  const bodyWrap = el("div", { class: "rin-comment-popover-body" }, options.body);
  const panel = el(
    "div",
    {
      class: "rin-comment-popover",
      role: "dialog",
      "aria-modal": "false",
      hidden: true,
    },
    header,
    bodyWrap,
  );
  panel.hidden = true;

  function setAnchorExpanded(anchor: HTMLElement | null, expanded: boolean): void {
    if (!anchor) return;
    anchor.setAttribute("aria-expanded", expanded ? "true" : "false");
  }

  function reposition(): void {
    if (!openState || !activeAnchor) return;
    const rect = activeAnchor.getBoundingClientRect();
    const viewportW = document.documentElement.clientWidth || window.innerWidth || 0;
    const viewportH = window.innerHeight || document.documentElement.clientHeight || 0;
    const popW = panel.offsetWidth || Math.min(416, Math.max(240, viewportW - POPOVER_MARGIN * 2));
    const popH = panel.offsetHeight || 280;

    const minLeft = POPOVER_MARGIN;
    const maxLeft = Math.max(minLeft, viewportW - popW - POPOVER_MARGIN);
    const desiredLeft = rect.right - popW;
    const left = Math.min(Math.max(desiredLeft, minLeft), maxLeft);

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
    if (!openState) return;
    const target = event.target as HTMLElement | null;
    if (!target) return;
    if (panel.contains(target)) return;
    if (target.closest?.("[data-rin-new-comment], [data-rin-comment-reply-id]")) return;
    close({ restoreFocus: false });
  }

  function onDocumentKeydown(event: Event): void {
    if (!openState) return;
    const keyEvent = event as KeyboardEvent;
    if (keyEvent.key === "Escape") {
      keyEvent.preventDefault();
      keyEvent.stopImmediatePropagation?.();
      close({ restoreFocus: true });
    }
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

  function onWindowResize(): void {
    reposition();
  }

  function bindScrollContainer(anchor: HTMLElement): void {
    const next = anchor.closest?.(".rin-comments-drawer-body") as HTMLElement | null;
    if (activeScrollContainer === next) return;
    activeScrollContainer?.removeEventListener("scroll", onScroll);
    activeScrollContainer = next;
    activeScrollContainer?.addEventListener("scroll", onScroll, { passive: true });
  }

  function unbindScrollContainer(): void {
    activeScrollContainer?.removeEventListener("scroll", onScroll);
    activeScrollContainer = null;
  }

  function bindGlobalListeners(): void {
    if (listenersBound) return;
    listenersBound = true;
    document.addEventListener("click", onDocumentClick);
    document.addEventListener("keydown", onDocumentKeydown);
    window.addEventListener("resize", onWindowResize);
    window.addEventListener("scroll", onScroll, { passive: true });
  }

  function unbindGlobalListeners(): void {
    if (!listenersBound) return;
    listenersBound = false;
    document.removeEventListener("click", onDocumentClick);
    document.removeEventListener("keydown", onDocumentKeydown);
    window.removeEventListener("resize", onWindowResize);
    window.removeEventListener("scroll", onScroll);
  }

  function open(anchor: HTMLElement): void {
    if (!panel.isConnected) {
      document.body.appendChild(panel);
    }
    if (activeAnchor && activeAnchor !== anchor) {
      setAnchorExpanded(activeAnchor, false);
    }
    activeAnchor = anchor;
    setAnchorExpanded(anchor, true);
    panel.hidden = false;
    panel.dataset.open = "true";
    openState = true;
    bindGlobalListeners();
    bindScrollContainer(anchor);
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
    unbindScrollContainer();
    unbindGlobalListeners();
    options.onClose?.();
    if (opts?.restoreFocus && prevAnchor && typeof prevAnchor.focus === "function") {
      prevAnchor.focus();
    }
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
