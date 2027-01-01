import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createCommentPopover } from "../island/comment-popover.ts";

type Listener = (ev: Event) => void;

class MockElement {
  tagName: string;
  children: MockElement[] = [];
  parentElement: MockElement | null = null;
  attributes = new Map<string, string>();
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  textContent = "";
  hidden = false;
  className = "";
  offsetWidth = 360;
  offsetHeight = 260;
  focused = false;
  rect = { left: 500, right: 580, top: 120, bottom: 152, width: 80, height: 32 };
  private listeners = new Map<string, Listener[]>();

  classList = {
    add: (...names: string[]) => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const n of names) set.add(n);
      this.className = [...set].join(" ");
    },
    remove: (...names: string[]) => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const n of names) set.delete(n);
      this.className = [...set].join(" ");
    },
    contains: (name: string) => this.className.split(/\s+/).includes(name),
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  get isConnected(): boolean {
    let cur: MockElement | null = this;
    while (cur) {
      if (cur.tagName === "BODY") return true;
      cur = cur.parentElement;
    }
    return false;
  }

  appendChild(child: MockElement): MockElement {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  append(...nodes: (MockElement | string)[]): void {
    for (const node of nodes) {
      if (typeof node === "string") this.textContent += node;
      else this.appendChild(node);
    }
  }

  remove(): void {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
    this.parentElement = null;
  }

  contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }

  closest(selector: string): MockElement | null {
    const selectors = selector.split(",").map((s) => s.trim());
    let cur: MockElement | null = this;
    while (cur) {
      for (const s of selectors) {
        const attrMatch = s.match(/^\[([^\]]+)\]$/);
        if (attrMatch?.[1] && cur.attributes.has(attrMatch[1])) return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
    if (name === "class") this.className = String(value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? [];
    this.listeners.set(
      type,
      list.filter((l) => l !== fn),
    );
  }

  dispatch(type: string, extra: Record<string, unknown> = {}): void {
    const ev = {
      type,
      target: this,
      preventDefault() {},
      stopPropagation() {},
      ...extra,
    } as unknown as Event;
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(ev);
  }

  getBoundingClientRect() {
    return { ...this.rect };
  }

  focus(): void {
    this.focused = true;
  }
}

describe("createCommentPopover", () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevNode = globalThis.Node;
  let body: MockElement;
  let docListeners: Map<string, Listener[]>;
  let winListeners: Map<string, Listener[]>;
  let viewportH = 700;
  let viewportW = 1024;

  function emitDoc(type: string, target: unknown, extra: Record<string, unknown> = {}): void {
    const ev = {
      type,
      target,
      preventDefault() {},
      ...extra,
    } as unknown as Event;
    for (const fn of [...(docListeners.get(type) ?? [])]) fn(ev);
  }

  beforeEach(() => {
    body = new MockElement("body");
    docListeners = new Map();
    winListeners = new Map();
    viewportH = 700;
    viewportW = 1024;

    globalThis.Node = MockElement as unknown as typeof Node;
    globalThis.document = {
      body,
      documentElement: {
        get clientWidth() {
          return viewportW;
        },
        get clientHeight() {
          return viewportH;
        },
      },
      createElement: (tag: string) => new MockElement(tag),
      createElementNS: (_ns: string, tag: string) => new MockElement(tag),
      createTextNode: (text: string) => ({ textContent: text }),
      addEventListener: (type: string, fn: Listener) => {
        const list = docListeners.get(type) ?? [];
        list.push(fn);
        docListeners.set(type, list);
      },
      removeEventListener: (type: string, fn: Listener) => {
        docListeners.set(
          type,
          (docListeners.get(type) ?? []).filter((l) => l !== fn),
        );
      },
    } as unknown as Document;

    globalThis.window = {
      scrollX: 0,
      scrollY: 100,
      get innerWidth() {
        return viewportW;
      },
      get innerHeight() {
        return viewportH;
      },
      addEventListener: (type: string, fn: Listener) => {
        const list = winListeners.get(type) ?? [];
        list.push(fn);
        winListeners.set(type, list);
      },
      removeEventListener: (type: string, fn: Listener) => {
        winListeners.set(
          type,
          (winListeners.get(type) ?? []).filter((l) => l !== fn),
        );
      },
    } as unknown as Window & typeof globalThis;
  });

  afterEach(() => {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.Node = prevNode;
  });

  test("positions below anchor, right-aligned, and flips above when bottom overflows", () => {
    const form = new MockElement("form");
    const pop = createCommentPopover({
      title: "Write comment",
      closeLabel: "Cancel",
      body: form as unknown as HTMLElement,
    });
    const anchor = new MockElement("button");
    anchor.rect = { left: 500, right: 580, top: 120, bottom: 152, width: 80, height: 32 };
    body.appendChild(anchor);

    pop.open(anchor as unknown as HTMLElement);
    expect(pop.isOpen()).toBe(true);
    expect(anchor.getAttribute("aria-expanded")).toBe("true");
    expect(pop.element.dataset.placement).toBe("bottom");
    // Viewport-relative coordinates (position: fixed) ignore window.scrollY
    expect(pop.element.style.left).toBe("220px");
    expect(pop.element.style.top).toBe("160px");

    // Flip above when near bottom of viewport
    anchor.rect = { left: 20, right: 100, top: 580, bottom: 612, width: 80, height: 32 };
    pop.reposition();
    expect(pop.element.dataset.placement).toBe("top");
    expect(pop.element.style.left).toBe("12px"); // clamped to left margin
    expect(pop.element.style.top).toBe("312px"); // 580 - 260 - 8

    pop.destroy();
  });

  test("switches anchors cleanly and dismisses on outside click and Escape", () => {
    let closedCount = 0;
    const form = new MockElement("form");
    const pop = createCommentPopover({
      title: "Write comment",
      closeLabel: "Cancel",
      body: form as unknown as HTMLElement,
      onClose: () => {
        closedCount += 1;
      },
    });
    const a1 = new MockElement("button");
    a1.setAttribute("data-rin-new-comment", "");
    const a2 = new MockElement("button");
    a2.setAttribute("data-rin-comment-reply-id", "5");
    const outside = new MockElement("div");
    body.append(a1, a2, outside);

    pop.open(a1 as unknown as HTMLElement);
    pop.open(a2 as unknown as HTMLElement);
    expect(a1.getAttribute("aria-expanded")).toBe("false");
    expect(a2.getAttribute("aria-expanded")).toBe("true");
    expect(pop.getAnchor()).toBe(a2 as unknown as HTMLElement);

    // Click inside popover or on another reply trigger does NOT close
    emitDoc("click", form);
    expect(pop.isOpen()).toBe(true);
    emitDoc("click", a1);
    expect(pop.isOpen()).toBe(true);

    // Outside click closes without stealing focus
    a2.focused = false;
    emitDoc("click", outside);
    expect(pop.isOpen()).toBe(false);
    expect(a2.getAttribute("aria-expanded")).toBe("false");
    expect(a2.focused).toBe(false);
    expect(closedCount).toBe(1);

    // Escape closes, stops immediate propagation, and restores focus to anchor
    let stopped = false;
    pop.open(a2 as unknown as HTMLElement);
    emitDoc("keydown", outside, {
      key: "Escape",
      stopImmediatePropagation: () => {
        stopped = true;
      },
    });
    expect(pop.isOpen()).toBe(false);
    expect(stopped).toBe(true);
    expect(a2.focused).toBe(true);
    expect(closedCount).toBe(2);

    pop.destroy();
  });

  test("repositions and closes when drawer scroll container scrolls anchor out of view", () => {
    const form = new MockElement("form");
    const pop = createCommentPopover({
      title: "Write comment",
      closeLabel: "Cancel",
      body: form as unknown as HTMLElement,
    });
    const container = new MockElement("div");
    container.classList.add("rin-comments-drawer-body");
    container.rect = { left: 800, right: 1240, top: 60, bottom: 680, width: 440, height: 620 };
    const origClosest = MockElement.prototype.closest;
    const anchor = new MockElement("button");
    anchor.closest = (sel: string) =>
      sel.includes("rin-comments-drawer-body") ? container : origClosest.call(anchor, sel);
    anchor.rect = { left: 900, right: 980, top: 200, bottom: 232, width: 80, height: 32 };
    container.appendChild(anchor);
    body.appendChild(container);

    pop.open(anchor as unknown as HTMLElement);
    expect(pop.isOpen()).toBe(true);
    expect(pop.element.style.top).toBe("240px");

    // Scroll within visible container bounds -> repositions
    anchor.rect = { left: 900, right: 980, top: 140, bottom: 172, width: 80, height: 32 };
    container.dispatch("scroll");
    expect(pop.isOpen()).toBe(true);
    expect(pop.element.style.top).toBe("180px");

    // Scroll anchor past top of container -> closes cleanly
    anchor.rect = { left: 900, right: 980, top: 10, bottom: 42, width: 80, height: 32 };
    container.dispatch("scroll");
    expect(pop.isOpen()).toBe(false);

    pop.destroy();
  });

  test("keeps popover open when a clicked child detaches itself during bubbling (composedPath)", () => {
    const form = new MockElement("form");
    const detachedBtn = new MockElement("button");
    const pop = createCommentPopover({
      title: "Write comment",
      closeLabel: "Cancel",
      body: form as unknown as HTMLElement,
    });
    const anchor = new MockElement("button");
    body.appendChild(anchor);
    pop.open(anchor as unknown as HTMLElement);
    expect(pop.isOpen()).toBe(true);

    // Simulate clicking an image remove button that already detached itself before document click runs
    emitDoc("click", detachedBtn, {
      composedPath: () => [detachedBtn, form, pop.element],
    });
    expect(pop.isOpen()).toBe(true);

    // Truly outside click with composedPath not containing panel still closes
    const outside = new MockElement("div");
    emitDoc("click", outside, {
      composedPath: () => [outside, body],
    });
    expect(pop.isOpen()).toBe(false);

    pop.destroy();
  });

  test("repositions via ResizeObserver when async content grows above anchor and disconnects on close", () => {
    const prevResizeObserver = globalThis.ResizeObserver;
    const observers: Array<{ cb: () => void; disconnected: boolean }> = [];
    globalThis.ResizeObserver = class {
      private entry: { cb: () => void; disconnected: boolean };
      constructor(cb: () => void) {
        this.entry = { cb, disconnected: false };
        observers.push(this.entry);
      }
      observe() {}
      unobserve() {}
      disconnect() {
        this.entry.disconnected = true;
      }
    } as unknown as typeof ResizeObserver;

    try {
      const form = new MockElement("form");
      const pop = createCommentPopover({
        title: "Write comment",
        closeLabel: "Cancel",
        body: form as unknown as HTMLElement,
      });
      const anchor = new MockElement("button");
      anchor.rect = { left: 500, right: 580, top: 680, bottom: 712, width: 80, height: 32 };
      body.appendChild(anchor);

      pop.open(anchor as unknown as HTMLElement);
      expect(pop.element.dataset.placement).toBe("top");
      expect(pop.element.style.top).toBe("412px");

      // Simulate Turnstile widget mounting inside popover and expanding height by 70px
      (pop.element as unknown as MockElement).offsetHeight = 330;
      for (const obs of observers) {
        if (!obs.disconnected) obs.cb();
      }
      expect(pop.element.style.top).toBe("342px");

      pop.close({ restoreFocus: false });
      expect(observers.every((o) => o.disconnected)).toBe(true);
      pop.destroy();
    } finally {
      globalThis.ResizeObserver = prevResizeObserver;
    }
  });
});
