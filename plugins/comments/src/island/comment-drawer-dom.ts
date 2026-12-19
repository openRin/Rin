import { el, lucideSvg } from "@openrin/ui/dom";
import { MessageSquare, X } from "lucide";

const SWIPE_CLOSE_PX = 80;
const MOBILE_BREAKPOINT_PX = 768;
const DEFAULT_HEADER_SCROLL_OFFSET_PX = 96;

export function getHeaderScrollOffset(): number {
  const root = document.documentElement;
  if (!root || typeof getComputedStyle !== "function") return DEFAULT_HEADER_SCROLL_OFFSET_PX;
  const raw = getComputedStyle(root).getPropertyValue("--header-scroll-offset").trim();
  if (!raw) return DEFAULT_HEADER_SCROLL_OFFSET_PX;
  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_HEADER_SCROLL_OFFSET_PX;
  if (raw.endsWith("rem")) {
    const rootFontSize = Number.parseFloat(getComputedStyle(root).fontSize) || 16;
    return parsed * rootFontSize;
  }
  return parsed;
}

export interface DrawerDom {
  backdrop: HTMLElement;
  panel: HTMLElement;
  body: HTMLElement;
  handle: HTMLElement;
  header: HTMLElement;
  closeBtn: HTMLButtonElement;
  fabTrigger: HTMLButtonElement;
  fabLabel: HTMLElement;
  tocHost: HTMLElement | null;
  tocWrap: HTMLElement | null;
  tocTrigger: HTMLButtonElement | null;
  tocLabel: HTMLElement | null;
}

function makeCountSpan(initial: string) {
  return el(
    "span",
    { class: "rin-comments-trigger-count", dataset: { rinCommentsCount: "" } },
    initial,
  );
}

export function createDrawerDom(options: {
  title: string;
  openLabel: string;
  closeLabel: string;
  initialCount: string;
}): DrawerDom {
  const fabLabel = el("span", { class: "rin-comments-fab-label" }, options.openLabel);
  const fabTrigger = el(
    "button",
    {
      type: "button",
      class: "rin-comments-fab",
      "aria-label": options.openLabel,
      "aria-expanded": "false",
    },
    lucideSvg(MessageSquare, 16),
    fabLabel,
    makeCountSpan(options.initialCount),
  ) as HTMLButtonElement;

  const tocHost =
    document.querySelector<HTMLElement>("[data-rin-comments-toc-anchor]") ??
    document.querySelector<HTMLElement>("#rin-toc");
  const tocLabel = tocHost
    ? el("span", { class: "rin-comments-toc-btn-label" }, options.openLabel)
    : null;
  const tocTrigger =
    tocHost && tocLabel
      ? (el(
          "button",
          {
            type: "button",
            class: "rin-comments-toc-btn",
            "aria-label": options.openLabel,
            "aria-expanded": "false",
          },
          lucideSvg(MessageSquare, 15),
          tocLabel,
          makeCountSpan(options.initialCount),
        ) as HTMLButtonElement)
      : null;
  const tocWrap =
    tocHost && tocTrigger ? el("div", { class: "rin-comments-toc-action" }, tocTrigger) : null;
  if (tocHost && tocWrap) tocHost.appendChild(tocWrap);

  const handle = el(
    "div",
    { class: "rin-comments-drawer-handle", "aria-hidden": "true" },
    el("span", { class: "rin-comments-drawer-handle-pill" }),
  );
  const closeBtn = el(
    "button",
    {
      type: "button",
      class: "rin-comments-drawer-close",
      "aria-label": options.closeLabel,
    },
    lucideSvg(X, 16),
  ) as HTMLButtonElement;
  const titleEl = el(
    "h2",
    { class: "rin-comments-drawer-title", id: "rin-comments-drawer-title" },
    options.title,
    " (",
    el("span", { dataset: { rinCommentsCount: "" } }, options.initialCount),
    ")",
  );
  const header = el(
    "div",
    { class: "rin-comments-drawer-header" },
    el("div", { class: "rin-comments-drawer-title-group" }, lucideSvg(MessageSquare, 16), titleEl),
    closeBtn,
  );
  const body = el("div", { class: "rin-comments-drawer-body" });
  const panel = el(
    "aside",
    {
      class: "rin-comments-drawer-panel",
      role: "dialog",
      "aria-modal": "true",
      "aria-labelledby": "rin-comments-drawer-title",
      hidden: true,
    },
    handle,
    header,
    body,
  );
  const backdrop = el("div", { class: "rin-comments-drawer-backdrop", hidden: true }, panel);
  panel.hidden = true;
  backdrop.hidden = true;

  return {
    backdrop,
    panel,
    body,
    handle,
    header,
    closeBtn,
    fabTrigger,
    fabLabel,
    tocHost,
    tocWrap,
    tocTrigger,
    tocLabel,
  };
}

export function bindDrawerSwipe(
  panel: HTMLElement,
  dragHandles: readonly HTMLElement[],
  ignoreEl: HTMLElement,
  onClose: () => void,
): () => void {
  let startY: number | null = null;
  let deltaY = 0;

  const onMove = (ev: Event) => {
    if (startY === null) return;
    const dy = (ev as PointerEvent).clientY - startY;
    if (dy <= 0) return;
    deltaY = dy;
    panel.style.transition = "none";
    panel.style.transform = `translateY(${Math.round(dy)}px)`;
  };
  const onEnd = () => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onEnd);
    window.removeEventListener("pointercancel", onEnd);
    const shouldClose = startY !== null && deltaY > SWIPE_CLOSE_PX;
    startY = null;
    deltaY = 0;
    panel.style.transition = "";
    panel.style.transform = "";
    if (shouldClose) onClose();
  };
  const onStart = (ev: Event) => {
    const pe = ev as PointerEvent;
    if ((window.innerWidth || 0) >= MOBILE_BREAKPOINT_PX || ignoreEl.contains(pe.target as Node)) {
      return;
    }
    startY = pe.clientY;
    deltaY = 0;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  };

  for (const elHandle of dragHandles) {
    elHandle.addEventListener("pointerdown", onStart);
  }
  return () => {
    onEnd();
    for (const elHandle of dragHandles) {
      elHandle.removeEventListener("pointerdown", onStart);
    }
  };
}
