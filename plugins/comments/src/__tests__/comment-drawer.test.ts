import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createCommentDrawer, incrementCommentsCount } from "../island/comment-drawer.ts";
import { createCommentPopover } from "../island/comment-popover.ts";

type Listener = (ev: Event) => void;

class MockEl {
  tagName: string;
  id = "";
  children: MockEl[] = [];
  parentElement: MockEl | null = null;
  attributes = new Map<string, string>();
  dataset: Record<string, string> = {};
  style: Record<string, string> = { overflow: "", paddingRight: "", transition: "", transform: "" };
  textContent = "";
  hidden = false;
  className = "";
  tabIndex = 0;
  offsetWidth = 360;
  offsetHeight = 260;
  focused = false;
  rect = { left: 400, right: 480, top: 120, bottom: 152, width: 80, height: 32 };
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
    let cur: MockEl | null = this;
    while (cur) {
      if (cur.tagName === "BODY") return true;
      cur = cur.parentElement;
    }
    return false;
  }

  get offsetParent(): MockEl | null {
    return this.hidden ? null : this.parentElement;
  }

  appendChild(child: MockEl): MockEl {
    if (child.parentElement) child.remove();
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  insertBefore(child: MockEl, ref: MockEl | null): MockEl {
    if (child.parentElement) child.remove();
    child.parentElement = this;
    const idx = ref ? this.children.indexOf(ref) : -1;
    if (idx >= 0) this.children.splice(idx, 0, child);
    else this.children.push(child);
    return child;
  }

  append(...nodes: (MockEl | string)[]): void {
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
    return target === this || this.children.some((c) => c.contains(target));
  }

  private matches(sel: string): boolean {
    const s = sel.trim();
    if (s.startsWith(".")) {
      const m = s.match(/^\.([a-zA-Z0-9_-]+)(?:\[data-open="([^"]+)"\])?$/);
      if (!m?.[1] || !this.classList.contains(m[1])) return false;
      return !m[2] || this.dataset.open === m[2];
    }
    if (s === "[data-rin-comments-count]") {
      return this.attributes.has("data-rin-comments-count") || "rinCommentsCount" in this.dataset;
    }
    if (s === "[data-rin-comments-placeholder]") {
      return (
        this.attributes.has("data-rin-comments-placeholder") ||
        "rinCommentsPlaceholder" in this.dataset
      );
    }
    const attrMatch = s.match(/^\[([^\]]+)\]$/);
    if (attrMatch?.[1]) return this.attributes.has(attrMatch[1]);
    return false;
  }

  closest(selector: string): MockEl | null {
    const parts = selector.split(",").map((s) => s.trim());
    let cur: MockEl | null = this;
    while (cur) {
      if (parts.some((p) => cur?.matches(p))) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selector: string): MockEl[] {
    const parts = selector.split(",").map((s) => s.trim());
    const out: MockEl[] = [];
    const walk = (node: MockEl) => {
      for (const c of node.children) {
        if (parts.some((p) => c.matches(p))) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): MockEl | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
    if (name === "class") this.className = String(value);
    if (name === "id") this.id = String(value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: Listener): void {
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter((l) => l !== fn),
    );
  }

  dispatch(type: string, target: MockEl = this, extra: Record<string, unknown> = {}): void {
    const ev = {
      type,
      target,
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

describe("createCommentDrawer", () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevNode = globalThis.Node;
  const prevIO = globalThis.IntersectionObserver;
  const prevMO = globalThis.MutationObserver;
  let body: MockEl;
  let docListeners: Map<string, Listener[]>;
  let winListeners: Map<string, Listener[]>;
  let viewportW = 1280;

  function emitDoc(type: string, target: unknown, extra: Record<string, unknown> = {}): void {
    let stoppedImmediate = false;
    const ev = {
      type,
      target,
      preventDefault() {},
      stopImmediatePropagation() {
        stoppedImmediate = true;
      },
      ...extra,
    } as unknown as Event;
    for (const fn of [...(docListeners.get(type) ?? [])]) {
      fn(ev);
      if (stoppedImmediate) break;
    }
  }

  function emitWin(type: string, extra: Record<string, unknown> = {}): void {
    const ev = { type, preventDefault() {}, ...extra } as unknown as Event;
    for (const fn of [...(winListeners.get(type) ?? [])]) fn(ev);
  }

  beforeEach(() => {
    body = new MockEl("body");
    docListeners = new Map();
    winListeners = new Map();
    viewportW = 1280;
    globalThis.Node = MockEl as unknown as typeof Node;
    globalThis.IntersectionObserver = undefined as unknown as typeof IntersectionObserver;
    globalThis.MutationObserver = undefined as unknown as typeof MutationObserver;
    globalThis.document = {
      body,
      activeElement: null,
      documentElement: {
        get clientWidth() {
          return viewportW;
        },
        get clientHeight() {
          return 720;
        },
      },
      createElement: (tag: string) => new MockEl(tag),
      createElementNS: (_ns: string, tag: string) => new MockEl(tag),
      createTextNode: (text: string) => ({ textContent: text }),
      querySelector: (sel: string) => body.querySelector(sel),
      querySelectorAll: (sel: string) => body.querySelectorAll(sel),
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
      get innerWidth() {
        return viewportW;
      },
      get innerHeight() {
        return 720;
      },
      matchMedia: () => ({ matches: true }),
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
    globalThis.IntersectionObserver = prevIO;
    globalThis.MutationObserver = prevMO;
  });

  function setupPageWithComments(count = "3", withToc = true) {
    const wrap = new MockEl("div");
    const section = new MockEl("section");
    section.id = "comments";
    const countSpan = new MockEl("span");
    countSpan.dataset.rinCommentsCount = "";
    countSpan.textContent = count;
    section.appendChild(countSpan);
    const afterSibling = new MockEl("footer");
    wrap.append(section, afterSibling);
    body.appendChild(wrap);
    if (withToc) {
      const toc = new MockEl("aside");
      toc.classList.add("classic-desktop-toc");
      body.appendChild(toc);
    }
    return { wrap, section, afterSibling };
  }

  test("reparents #comments into drawer on open and restores to exact placeholder on close", () => {
    const { wrap, section, afterSibling } = setupPageWithComments("3", true);
    const drawer = createCommentDrawer({
      rootSection: section as unknown as HTMLElement,
      title: "Comments",
      openLabel: "Open comments",
      closeLabel: "Close comments",
      hint: "Also shown below",
    });

    // Neither drawer trigger carries data-rin-island-trigger
    expect(drawer.fabTrigger.getAttribute("data-rin-island-trigger")).toBeNull();
    expect(drawer.tocTrigger).not.toBeNull();
    expect(drawer.tocTrigger?.getAttribute("data-rin-island-trigger")).toBeNull();

    drawer.open(drawer.tocTrigger);
    expect(drawer.isOpen()).toBe(true);
    expect(drawer.body.contains(section as unknown as Node)).toBe(true);
    expect(wrap.querySelector("[data-rin-comments-placeholder]")).not.toBeNull();
    expect(body.style.overflow).toBe("hidden");

    // Clicking panel itself does NOT close drawer; clicking backdrop directly closes it
    (drawer.backdrop as unknown as MockEl).dispatch("click", drawer.panel as unknown as MockEl);
    expect(drawer.isOpen()).toBe(true);
    (drawer.backdrop as unknown as MockEl).dispatch("click", drawer.backdrop as unknown as MockEl);
    expect(drawer.isOpen()).toBe(false);

    // Node restored before original footer sibling, placeholder removed, scroll unlocked
    expect(wrap.children[0]).toBe(section);
    expect(wrap.children[1]).toBe(afterSibling);
    expect(wrap.querySelector("[data-rin-comments-placeholder]")).toBeNull();
    expect(body.style.overflow).toBe("");

    drawer.destroy();
  });

  test("Escape closes popover first and drawer second, and syncs all comment counters", () => {
    const { section } = setupPageWithComments("4", true);
    const form = new MockEl("form");
    const popover = createCommentPopover({
      title: "Write comment",
      closeLabel: "Cancel",
      body: form as unknown as HTMLElement,
    });
    const drawer = createCommentDrawer({
      rootSection: section as unknown as HTMLElement,
      title: "Comments",
      openLabel: "Open comments",
      closeLabel: "Close comments",
      onBeforeClose: () => popover.close({ restoreFocus: false }),
      isPopoverOpen: () => popover.isOpen(),
    });

    // 4 counters: inline heading + drawer header + FAB + TOC button
    const counters = body.querySelectorAll("[data-rin-comments-count]");
    expect(counters.length).toBe(4);
    expect(incrementCommentsCount()).toBe(5);
    for (const c of counters) expect(c.textContent).toBe("5");

    drawer.open(drawer.fabTrigger);
    const anchor = new MockEl("button");
    section.appendChild(anchor);
    popover.open(anchor as unknown as HTMLElement);
    expect(drawer.isOpen()).toBe(true);
    expect(popover.isOpen()).toBe(true);

    // 1st Escape closes only popover
    emitDoc("keydown", form, { key: "Escape" });
    expect(popover.isOpen()).toBe(false);
    expect(drawer.isOpen()).toBe(true);

    // 2nd Escape closes drawer
    emitDoc("keydown", section, { key: "Escape" });
    expect(drawer.isOpen()).toBe(false);

    popover.destroy();
    drawer.destroy();
  });

  test("supports mobile swipe-down-to-close on drawer header", () => {
    viewportW = 390;
    const { section } = setupPageWithComments("2", false);
    const drawer = createCommentDrawer({
      rootSection: section as unknown as HTMLElement,
      title: "Comments",
      openLabel: "Open comments",
      closeLabel: "Close comments",
    });

    drawer.open(drawer.fabTrigger);
    const header = (drawer.panel as unknown as MockEl).querySelector(".rin-comments-drawer-header");
    expect(header).not.toBeNull();
    header?.dispatch("pointerdown", header, { clientY: 100 });
    emitWin("pointermove", { clientY: 220 });
    expect(drawer.panel.style.transform).toBe("translateY(120px)");
    emitWin("pointerup");
    expect(drawer.isOpen()).toBe(false);

    drawer.destroy();
  });
});
