import { el } from "@openrin/ui/dom";
import { bindDrawerSwipe, createDrawerDom } from "./comment-drawer-dom.ts";

export interface CommentDrawerOptions {
  rootSection: HTMLElement;
  title: string;
  openLabel: string;
  closeLabel: string;
  hint?: string;
  onBeforeClose?: () => void;
  isPopoverOpen?: () => boolean;
}

export interface CommentDrawerHandle {
  readonly backdrop: HTMLElement;
  readonly panel: HTMLElement;
  readonly body: HTMLElement;
  readonly fabTrigger: HTMLButtonElement;
  readonly tocTrigger: HTMLButtonElement | null;
  open: (trigger?: HTMLElement | null, opts?: { focusClose?: boolean }) => void;
  close: (opts?: { restoreFocus?: boolean; immediate?: boolean }) => void;
  isOpen: () => boolean;
  destroy: () => void;
}

const CLOSE_MS = 220;

export function incrementCommentsCount(root: ParentNode = document): number {
  const nodes = root.querySelectorAll<HTMLElement>("[data-rin-comments-count]");
  const next = (Number.parseInt(nodes[0]?.textContent ?? "0", 10) || 0) + 1;
  for (const node of nodes) node.textContent = String(next);
  return next;
}

const isReducedMotion = () =>
  Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);

export function createCommentDrawer(options: CommentDrawerOptions): CommentDrawerHandle {
  const { rootSection } = options;
  const initialCount =
    rootSection.querySelector<HTMLElement>("[data-rin-comments-count]")?.textContent?.trim() || "0";
  const placeholder = el("div", { hidden: true, dataset: { rinCommentsPlaceholder: "" } });

  const dom = createDrawerDom({ ...options, initialCount });
  const {
    backdrop,
    panel,
    body,
    handle,
    header,
    closeBtn,
    fabTrigger,
    tocHost,
    tocWrap,
    tocTrigger,
  } = dom;

  let openState = false;
  let commentsVisible = false;
  let closeTimer: ReturnType<typeof setTimeout> | null = null;
  let lastTrigger: HTMLElement | null = null;
  let prevOverflow = "";
  let prevPaddingRight = "";

  const setExpanded = (expanded: boolean) => {
    for (const btn of [fabTrigger, tocTrigger])
      btn?.setAttribute("aria-expanded", String(expanded));
  };

  const updateFab = () => {
    const tocVisible = Boolean(
      tocTrigger && tocHost && !tocHost.hidden && tocTrigger.offsetParent !== null,
    );
    const hide = openState || commentsVisible || tocVisible;
    if (hide) {
      fabTrigger.dataset.hidden = "true";
      fabTrigger.setAttribute("aria-hidden", "true");
    } else {
      delete fabTrigger.dataset.hidden;
      fabTrigger.removeAttribute("aria-hidden");
    }
    fabTrigger.tabIndex = hide ? -1 : 0;
  };

  const restoreSection = () => {
    if (!placeholder.parentElement) return;
    placeholder.parentElement.insertBefore(rootSection, placeholder);
    placeholder.remove();
  };

  const finalizeClose = (restoreFocus: boolean) => {
    closeTimer = null;
    restoreSection();
    backdrop.hidden = true;
    panel.hidden = true;
    panel.style.transform = "";
    panel.style.transition = "";
    document.body.style.overflow = prevOverflow;
    document.body.style.paddingRight = prevPaddingRight;
    updateFab();
    if (restoreFocus && lastTrigger?.isConnected) lastTrigger.focus?.();
  };

  const onKeydown = (event: Event) => {
    if (!openState || (event as KeyboardEvent).key !== "Escape") return;
    if (
      options.isPopoverOpen?.() ||
      document.querySelector?.('.rin-comment-popover[data-open="true"]')
    ) {
      return;
    }
    event.preventDefault();
    close({ restoreFocus: true });
  };

  function open(trigger?: HTMLElement | null, opts?: { focusClose?: boolean }): void {
    if (openState) return;
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = null;
    } else {
      prevOverflow = document.body.style.overflow;
      prevPaddingRight = document.body.style.paddingRight;
      const scrollbarW = (window.innerWidth || 0) - (document.documentElement?.clientWidth || 0);
      document.body.style.overflow = "hidden";
      if (scrollbarW > 0) document.body.style.paddingRight = `${scrollbarW}px`;
    }
    if (!backdrop.isConnected) document.body.appendChild(backdrop);
    if (!placeholder.parentElement && rootSection.parentElement) {
      rootSection.parentElement.insertBefore(placeholder, rootSection);
    }
    body.appendChild(rootSection);
    lastTrigger = trigger ?? (document.activeElement as HTMLElement | null);
    backdrop.hidden = false;
    panel.hidden = false;
    openState = true;
    setExpanded(true);
    updateFab();
    document.addEventListener("keydown", onKeydown);
    const markOpen = () => {
      if (!openState) return;
      backdrop.dataset.open = "true";
      panel.dataset.open = "true";
    };
    if (typeof requestAnimationFrame === "function" && !isReducedMotion()) {
      void panel.offsetWidth;
      requestAnimationFrame(markOpen);
    } else {
      markOpen();
    }
    if (opts?.focusClose !== false) closeBtn.focus?.({ preventScroll: true });
  }

  function close(opts?: { restoreFocus?: boolean; immediate?: boolean }): void {
    if (!openState) return;
    openState = false;
    options.onBeforeClose?.();
    delete backdrop.dataset.open;
    delete panel.dataset.open;
    setExpanded(false);
    document.removeEventListener("keydown", onKeydown);
    const restoreFocus = opts?.restoreFocus !== false;
    if (opts?.immediate || isReducedMotion()) {
      if (closeTimer) clearTimeout(closeTimer);
      finalizeClose(restoreFocus);
      return;
    }
    closeTimer = setTimeout(() => finalizeClose(restoreFocus), CLOSE_MS);
  }

  fabTrigger.addEventListener("click", () => open(fabTrigger));
  tocTrigger?.addEventListener("click", () => open(tocTrigger));
  closeBtn.addEventListener("click", () => close({ restoreFocus: true }));
  backdrop.addEventListener("click", (ev) => {
    if (ev.target === backdrop) close({ restoreFocus: true });
  });
  const unbindSwipe = bindDrawerSwipe(panel, [handle, header], closeBtn, () =>
    close({ restoreFocus: true }),
  );
  window.addEventListener("resize", updateFab);
  document.body.appendChild(backdrop);
  document.body.appendChild(fabTrigger);

  const io =
    typeof IntersectionObserver !== "undefined"
      ? new IntersectionObserver(
          (entries) => {
            commentsVisible = entries.some((entry) => entry.isIntersecting);
            updateFab();
          },
          { threshold: 0.05 },
        )
      : null;
  io?.observe(rootSection);

  const mo =
    tocHost && typeof MutationObserver !== "undefined" ? new MutationObserver(updateFab) : null;
  if (mo && tocHost) {
    mo.observe(tocHost, { attributes: true, attributeFilter: ["hidden", "class", "style"] });
  }
  updateFab();

  return {
    backdrop,
    panel,
    body,
    fabTrigger,
    tocTrigger,
    open,
    close,
    isOpen: () => openState,
    destroy: () => {
      if (openState) close({ restoreFocus: false, immediate: true });
      else if (closeTimer) {
        clearTimeout(closeTimer);
        finalizeClose(false);
      }
      io?.disconnect();
      mo?.disconnect();
      unbindSwipe();
      window.removeEventListener("resize", updateFab);
      document.removeEventListener("keydown", onKeydown);
      backdrop.remove();
      fabTrigger.remove();
      tocWrap?.remove();
    },
  };
}
