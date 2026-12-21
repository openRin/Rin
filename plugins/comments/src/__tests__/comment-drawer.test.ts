import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { commentsPublic as enPublic } from "../i18n/dictionaries/en/public.ts";
import { commentsPublic as jaPublic } from "../i18n/dictionaries/ja/public.ts";
import { commentsPublic as zhCNPublic } from "../i18n/dictionaries/zh-CN/public.ts";
import { commentsPublic as zhTWPublic } from "../i18n/dictionaries/zh-TW/public.ts";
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
    if (s.startsWith("#")) return this.id === s.slice(1);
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
  const prevGetComputedStyle = globalThis.getComputedStyle;
  let body: MockEl;
  let docListeners: Map<string, Listener[]>;
  let winListeners: Map<string, Listener[]>;
  let viewportW = 1280;
  let currentScrollY = 0;
  let headerOffsetCss = "96px";
  let scrollCalls: ScrollToOptions[] = [];
  let ioCallback: ((entries: Array<{ isIntersecting: boolean }>) => void) | null = null;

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
    currentScrollY = 0;
    headerOffsetCss = "96px";
    scrollCalls = [];
    ioCallback = null;
    globalThis.Node = MockEl as unknown as typeof Node;
    globalThis.IntersectionObserver = undefined as unknown as typeof IntersectionObserver;
    globalThis.MutationObserver = undefined as unknown as typeof MutationObserver;
    globalThis.getComputedStyle = (() => ({
      fontSize: "16px",
      getPropertyValue: (prop: string) =>
        prop === "--header-scroll-offset" ? headerOffsetCss : "",
    })) as unknown as typeof getComputedStyle;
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
      get scrollY() {
        return currentScrollY;
      },
      scrollTo: (opts: ScrollToOptions) => {
        scrollCalls.push(opts);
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
    globalThis.getComputedStyle = prevGetComputedStyle;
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
      toc.setAttribute("data-rin-comments-toc-anchor", "");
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
      backToTopLabel: "Back to top of comments",
      closeLabel: "Close comments",
    });

    expect(
      (drawer.panel as unknown as MockEl).querySelector(".rin-comments-drawer-hint"),
    ).toBeNull();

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

  test("styles remove TOC button border and redundant drawer hint across CSS and locales", () => {
    const css = readFileSync(resolve(import.meta.dir, "../styles.less"), "utf8");
    const tocActionMatch = css.match(/\.rin-comments-toc-action\s*\{([^}]*)\}/);
    expect(tocActionMatch).not.toBeNull();
    expect(tocActionMatch?.[1]).toContain("flex-shrink: 0;");
    const tocBtnMatch = css.match(/\.rin-comments-toc-btn\s*\{([^}]*(?:\{[^}]*\}[^}]*)*)\}/);
    expect(tocBtnMatch).not.toBeNull();
    expect(tocBtnMatch?.[1]).toContain("border: none;");
    expect(tocBtnMatch?.[1]).not.toContain("border: 1px solid");
    expect(tocBtnMatch?.[1]).not.toContain("border-color");
    expect(css).not.toContain(".rin-comments-drawer-hint");
    expect(css).not.toContain(".rin-comments-drawer-heading-meta");

    const dicts = [
      { d: zhCNPublic.comments, expected: "回到评论顶部" },
      { d: zhTWPublic.comments, expected: "回到評論頂部" },
      { d: enPublic.comments, expected: "Back to top of comments" },
      { d: jaPublic.comments, expected: "コメントの先頭へ" },
    ];
    for (const { d, expected } of dicts) {
      expect(d.backToTop as string).toBe(expected);
      expect("drawerHint" in d).toBe(false);
    }
  });

  test("prefers [data-rin-comments-toc-anchor] over #rin-toc and falls back to #rin-toc", () => {
    const { section } = setupPageWithComments("2", false);
    const fallbackToc = new MockEl("aside");
    fallbackToc.id = "rin-toc";
    body.appendChild(fallbackToc);

    const fallbackDrawer = createCommentDrawer({
      rootSection: section as unknown as HTMLElement,
      title: "Comments",
      openLabel: "Open comments",
      backToTopLabel: "Back to top of comments",
      closeLabel: "Close comments",
    });
    expect(fallbackToc.querySelector(".rin-comments-toc-action")).not.toBeNull();
    fallbackDrawer.destroy();

    const preferredAnchor = new MockEl("aside");
    preferredAnchor.setAttribute("data-rin-comments-toc-anchor", "");
    body.appendChild(preferredAnchor);

    const preferredDrawer = createCommentDrawer({
      rootSection: section as unknown as HTMLElement,
      title: "Comments",
      openLabel: "Open comments",
      backToTopLabel: "Back to top of comments",
      closeLabel: "Close comments",
    });
    expect(preferredAnchor.querySelector(".rin-comments-toc-action")).not.toBeNull();
    expect(fallbackToc.querySelector(".rin-comments-toc-action")).toBeNull();
    preferredDrawer.destroy();
  });

  test("switches trigger label live on scroll and scrolls to comments top when inside comments zone", () => {
    globalThis.IntersectionObserver = class {
      constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
        ioCallback = cb;
      }
      observe() {}
      disconnect() {}
    } as unknown as typeof IntersectionObserver;

    const { section } = setupPageWithComments("5", true);
    section.rect = { left: 0, right: 800, top: 1200, bottom: 1800, width: 800, height: 600 };
    headerOffsetCss = "6rem";

    const drawer = createCommentDrawer({
      rootSection: section as unknown as HTMLElement,
      title: "评论",
      openLabel: "查看评论",
      backToTopLabel: "回到评论顶部",
      closeLabel: "关闭评论",
    });

    const tocBtn = drawer.tocTrigger as unknown as MockEl;
    const tocLabel = tocBtn.querySelector(".rin-comments-toc-btn-label");
    const fabBtn = drawer.fabTrigger as unknown as MockEl;
    const fabLabel = fabBtn.querySelector(".rin-comments-fab-label");

    // Above #comments: shows "查看评论" and opens drawer on click
    expect(tocLabel?.textContent).toBe("查看评论");
    expect(fabLabel?.textContent).toBe("查看评论");
    expect(tocBtn.getAttribute("aria-label")).toBe("查看评论");
    expect(fabBtn.getAttribute("aria-label")).toBe("查看评论");

    tocBtn.dispatch("click");
    expect(drawer.isOpen()).toBe(true);
    expect(scrollCalls.length).toBe(0);
    drawer.close({ immediate: true });
    expect(drawer.isOpen()).toBe(false);

    // Scroll into #comments zone: label switches live to "回到评论顶部", clicking scrolls instead of opening drawer
    currentScrollY = 1000;
    section.rect = { left: 0, right: 800, top: 320, bottom: 920, width: 800, height: 600 };
    emitWin("scroll");
    expect(tocLabel?.textContent).toBe("回到评论顶部");
    expect(fabLabel?.textContent).toBe("回到评论顶部");
    expect(tocBtn.getAttribute("aria-label")).toBe("回到评论顶部");
    expect(fabBtn.getAttribute("aria-label")).toBe("回到评论顶部");

    tocBtn.dispatch("click");
    expect(drawer.isOpen()).toBe(false);
    expect(scrollCalls.length).toBe(1);
    // 6rem * 16px = 96px -> 1000 + 320 - 96 = 1224
    expect(scrollCalls[0]?.top).toBe(1224);
    expect(scrollCalls[0]?.behavior).toBe("auto");

    // Scroll back above #comments: label switches back to "查看评论" and click opens drawer
    currentScrollY = 100;
    section.rect = { left: 0, right: 800, top: 1100, bottom: 1700, width: 800, height: 600 };
    ioCallback?.([{ isIntersecting: false }]);
    emitWin("scroll");
    expect(tocLabel?.textContent).toBe("查看评论");
    expect(fabLabel?.textContent).toBe("查看评论");

    tocBtn.dispatch("click");
    expect(drawer.isOpen()).toBe(true);
    drawer.close({ immediate: true });

    // Cleanly detaches scroll and resize listeners
    drawer.destroy();
    expect(winListeners.get("scroll")?.length ?? 0).toBe(0);
    expect(winListeners.get("resize")?.length ?? 0).toBe(0);
  });

  test("hides FAB at top of #comments and shows back-to-top FAB when scrolled deep inside comments", () => {
    viewportW = 390;
    globalThis.IntersectionObserver = class {
      constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
        ioCallback = cb;
      }
      observe() {}
      disconnect() {}
    } as unknown as typeof IntersectionObserver;

    const { section } = setupPageWithComments("8", false);
    section.rect = { left: 0, right: 390, top: 240, bottom: 1400, width: 390, height: 1160 };
    headerOffsetCss = "96px";

    const drawer = createCommentDrawer({
      rootSection: section as unknown as HTMLElement,
      title: "评论",
      openLabel: "查看评论",
      backToTopLabel: "回到评论顶部",
      closeLabel: "关闭评论",
    });

    const fabBtn = drawer.fabTrigger as unknown as MockEl;
    const fabLabel = fabBtn.querySelector(".rin-comments-fab-label");

    // Right at top of #comments: FAB is hidden
    ioCallback?.([{ isIntersecting: true }]);
    expect(fabBtn.dataset.hidden).toBe("true");
    expect(fabBtn.getAttribute("aria-hidden")).toBe("true");
    expect(fabBtn.tabIndex).toBe(-1);

    // Scrolled deep inside comments (top < 96 - 24 = 72): FAB is shown with "回到评论顶部"
    currentScrollY = 1600;
    section.rect = { left: 0, right: 390, top: -180, bottom: 980, width: 390, height: 1160 };
    emitWin("scroll");
    expect(fabBtn.dataset.hidden).toBeUndefined();
    expect(fabBtn.getAttribute("aria-hidden")).toBeNull();
    expect(fabBtn.tabIndex).toBe(0);
    expect(fabLabel?.textContent).toBe("回到评论顶部");
    expect(fabBtn.getAttribute("aria-label")).toBe("回到评论顶部");

    // Clicking FAB scrolls to top of #comments instead of opening drawer
    fabBtn.dispatch("click");
    expect(drawer.isOpen()).toBe(false);
    expect(scrollCalls.length).toBe(1);
    expect(scrollCalls[0]?.top).toBe(1600 + -180 - 96);

    // Scrolled past #comments into footer (not intersecting, still deepInComments): FAB remains shown with "回到评论顶部"
    currentScrollY = 2500;
    section.rect = { left: 0, right: 390, top: -1080, bottom: -120, width: 390, height: 960 };
    ioCallback?.([{ isIntersecting: false }]);
    expect(fabBtn.dataset.hidden).toBeUndefined();
    expect(fabLabel?.textContent).toBe("回到评论顶部");

    drawer.destroy();
  });

  test("keeps trigger label unchanged during animated close transition while #comments is still in drawer", () => {
    globalThis.window.matchMedia = () => ({ matches: false }) as MediaQueryList;
    globalThis.IntersectionObserver = class {
      constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
        ioCallback = cb;
      }
      observe() {}
      disconnect() {}
    } as unknown as typeof IntersectionObserver;

    const inlineRect = { left: 0, right: 800, top: 1500, bottom: 2200, width: 800, height: 700 };
    const drawerRect = { left: 0, right: 800, top: 60, bottom: 700, width: 800, height: 640 };
    const { wrap, section } = setupPageWithComments("5", true);
    section.rect = { ...inlineRect };
    const origInsertBefore = wrap.insertBefore.bind(wrap);
    wrap.insertBefore = (child: MockEl, ref: MockEl | null) => {
      const res = origInsertBefore(child, ref);
      if (child === section) section.rect = { ...inlineRect };
      return res;
    };

    let closeFn: (() => void) | null = null;
    let closeDelay = -1;
    const origSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = ((fn: () => void, ms?: number) => {
      closeFn = fn;
      closeDelay = ms ?? 0;
      return 1 as unknown as ReturnType<typeof setTimeout>;
    }) as unknown as typeof setTimeout;

    const drawer = createCommentDrawer({
      rootSection: section as unknown as HTMLElement,
      title: "评论",
      openLabel: "查看评论",
      backToTopLabel: "回到评论顶部",
      closeLabel: "关闭评论",
    });

    try {
      const tocBtn = drawer.tocTrigger as unknown as MockEl;
      const tocLabel = tocBtn.querySelector(".rin-comments-toc-btn-label");
      const fabBtn = drawer.fabTrigger as unknown as MockEl;
      const fabLabel = fabBtn.querySelector(".rin-comments-fab-label");
      const assertOpenLabel = () => {
        expect(tocLabel?.textContent).toBe("查看评论");
        expect(tocBtn.getAttribute("aria-label")).toBe("查看评论");
        expect(fabLabel?.textContent).toBe("查看评论");
        expect(fabBtn.getAttribute("aria-label")).toBe("查看评论");
      };

      assertOpenLabel();

      // Open drawer: #comments moves into fixed drawer near viewport top and IO reports intersecting
      drawer.open(tocBtn as unknown as HTMLElement);
      section.rect = { ...drawerRect };
      ioCallback?.([{ isIntersecting: true }]);
      emitWin("scroll");
      assertOpenLabel();

      // Close drawer (animated 220ms): #comments remains inside drawer until finalizeClose
      drawer.close();
      expect(drawer.isOpen()).toBe(false);
      expect(closeDelay).toBe(220);
      expect(drawer.body.contains(section as unknown as Node)).toBe(true);
      assertOpenLabel();

      // Scroll and IO events firing mid-transition must not flash "回到评论顶部"
      ioCallback?.([{ isIntersecting: true }]);
      emitWin("scroll");
      assertOpenLabel();

      // Run finalizeClose: restores #comments to inlineRect (top: 1500) and resets commentsVisible
      expect(closeFn).not.toBeNull();
      (closeFn as unknown as () => void)();
      expect(drawer.body.contains(section as unknown as Node)).toBe(false);
      assertOpenLabel();

      // Subsequent scroll event after close still reports "查看评论"
      emitWin("scroll");
      assertOpenLabel();
    } finally {
      globalThis.setTimeout = origSetTimeout;
      drawer.destroy();
    }
  });
});
