import { CheckCircle2, type IconNode, Info, X, XCircle } from "lucide";

const SVG_NS = "http://www.w3.org/2000/svg";

export type DomChild = Node | string | number | false | null | undefined;

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, unknown> | null,
  ...children: DomChild[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === "class") {
        node.className = String(value);
      } else if (key === "dataset" && typeof value === "object") {
        for (const [dk, dv] of Object.entries(value as Record<string, unknown>)) {
          if (dv !== undefined && dv !== null && dv !== false) {
            node.dataset[dk] = String(dv);
          }
        }
      } else if (key.startsWith("on") && typeof value === "function") {
        node.addEventListener(key.slice(2).toLowerCase(), value as EventListener);
      } else if (value === true) {
        node.setAttribute(key, "");
      } else if (key in node && key !== "list" && key !== "type" && key !== "role") {
        (node as unknown as Record<string, unknown>)[key] = value;
      } else {
        node.setAttribute(key, String(value));
      }
    }
  }
  for (const child of children) {
    if (child === undefined || child === null || child === false) continue;
    node.append(child instanceof Node ? child : String(child));
  }
  return node;
}

export function lucideSvg(icon: IconNode, size = 16): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("xmlns", SVG_NS);
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const [tag, attrs] of icon) {
    const child = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined) child.setAttribute(k, String(v));
    }
    svg.append(child);
  }
  return svg;
}

export type ToastTone = "default" | "success" | "error" | "info";

let toasterEl: HTMLElement | null = null;

function ensureToaster(): HTMLElement {
  if (!toasterEl || !document.body.contains(toasterEl)) {
    toasterEl = el("div", {
      class: "rin-toaster",
      role: "status",
      "aria-live": "polite",
    });
    document.body.append(toasterEl);
  }
  return toasterEl;
}

export function showToast(message: string, tone: ToastTone = "default"): void {
  const host = ensureToaster();
  const iconNode =
    tone === "success" ? CheckCircle2 : tone === "error" ? XCircle : tone === "info" ? Info : null;

  const closeBtn = el(
    "button",
    {
      type: "button",
      class: "rin-toast-close",
      "aria-label": "Dismiss",
      onClick: () => item.remove(),
    },
    lucideSvg(X, 14),
  );

  const item = el(
    "div",
    { class: "rin-toast", dataset: { tone } },
    iconNode ? el("span", { class: "rin-toast-icon" }, lucideSvg(iconNode, 16)) : null,
    el("span", { class: "rin-toast-message" }, message),
    closeBtn,
  );

  host.append(item);
  setTimeout(() => item.remove(), 4000);
}

export interface DialogHandle {
  open: () => void;
  close: () => void;
  setTitle: (title: string) => void;
}

const openDialogClosers: Array<() => void> = [];

export function createDialog(options: {
  title: string;
  size?: "sm" | "md" | "lg";
  topLayer?: boolean;
  body: HTMLElement;
  onClose?: () => void;
}): DialogHandle {
  const titleEl = el("h2", { class: "rin-dialog-title" }, options.title);
  let overlay: HTMLElement | null = null;
  let content: HTMLElement | null = null;

  function onKeydown(event: KeyboardEvent) {
    if (event.key === "Escape" && openDialogClosers[openDialogClosers.length - 1] === close) {
      event.stopPropagation();
      close();
    }
  }

  function close() {
    if (!overlay && !content) return;
    const idx = openDialogClosers.lastIndexOf(close);
    if (idx !== -1) openDialogClosers.splice(idx, 1);
    overlay?.remove();
    content?.remove();
    overlay = null;
    content = null;
    window.removeEventListener("keydown", onKeydown);
    options.onClose?.();
  }

  function open() {
    if (content) return;
    const topLayer = options.topLayer ? "true" : undefined;
    overlay = el("div", {
      class: "rin-dialog-overlay",
      dataset: { topLayer },
      onClick: close,
    });
    const closeBtn = el(
      "button",
      { type: "button", class: "rin-dialog-close", "aria-label": "Close", onClick: close },
      lucideSvg(X, 16),
    );
    content = el(
      "div",
      {
        class: "rin-dialog-content",
        role: "dialog",
        "aria-modal": "true",
        dataset: { size: options.size ?? "md", topLayer },
      },
      el(
        "div",
        { class: "rin-dialog-header" },
        el("div", { class: "rin-dialog-heading" }, titleEl),
        closeBtn,
      ),
      el("div", { class: "rin-dialog-body" }, options.body),
    );
    openDialogClosers.push(close);
    document.body.append(overlay, content);
    window.addEventListener("keydown", onKeydown);
  }

  return {
    open,
    close,
    setTitle: (title: string) => {
      titleEl.textContent = title;
    },
  };
}

interface TurnstileApi {
  render: (container: HTMLElement, opts: Record<string, unknown>) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId?: string) => void;
}

let turnstileScriptPromise: Promise<TurnstileApi | null> | null = null;

function loadTurnstileApi(): Promise<TurnstileApi | null> {
  const win = window as unknown as { turnstile?: TurnstileApi };
  if (win.turnstile) return Promise.resolve(win.turnstile);
  if (!turnstileScriptPromise) {
    turnstileScriptPromise = new Promise((resolve) => {
      const script = document.createElement("script");
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.defer = true;
      script.onload = () => resolve(win.turnstile ?? null);
      script.onerror = () => resolve(null);
      document.head.append(script);
    });
  }
  return turnstileScriptPromise;
}

export function createTurnstileWidget(siteKey: string, onToken: (token: string) => void) {
  const container = el("div", { class: "rin-turnstile" });
  let widgetId: string | null = null;
  let destroyed = false;

  void loadTurnstileApi().then((api) => {
    if (destroyed || !api) return;
    widgetId = api.render(container, {
      sitekey: siteKey,
      callback: (token: string) => onToken(token),
      "expired-callback": () => onToken(""),
      "error-callback": () => onToken(""),
    });
  });

  return {
    element: container,
    reset() {
      onToken("");
      const win = window as unknown as { turnstile?: TurnstileApi };
      if (widgetId && win.turnstile) win.turnstile.reset(widgetId);
    },
    destroy() {
      destroyed = true;
      const win = window as unknown as { turnstile?: TurnstileApi };
      if (widgetId && win.turnstile) {
        win.turnstile.remove(widgetId);
        widgetId = null;
      }
    },
  };
}
