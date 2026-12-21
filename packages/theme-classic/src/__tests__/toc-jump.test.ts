import { describe, expect, test } from "bun:test";
import { BODY_ENHANCE_SCRIPT } from "../scripts/enhance.ts";

interface ListenerEntry {
  type: string;
  fn: (ev: unknown) => void;
  capture: boolean;
}

class MockEmitter {
  listeners: ListenerEntry[] = [];

  addEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opts?: boolean | { capture?: boolean },
  ) {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    this.listeners.push({ type, fn, capture });
  }

  removeEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opts?: boolean | { capture?: boolean },
  ) {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    this.listeners = this.listeners.filter(
      (item) => !(item.type === type && item.fn === fn && item.capture === capture),
    );
  }

  emit(type: string, ev: unknown = {}) {
    for (const item of [...this.listeners]) {
      if (item.type === type) item.fn(ev);
    }
  }

  count(type: string): number {
    return this.listeners.filter((item) => item.type === type).length;
  }
}

class MockElement extends MockEmitter {
  tagName: string;
  id = "";
  attrs = new Map<string, string>();
  dataset: Record<string, string> = {};
  style = {
    props: new Map<string, string>(),
    setProperty(k: string, v: string) {
      this.props.set(k, v);
    },
    getPropertyValue(k: string) {
      return this.props.get(k) ?? "";
    },
  };
  classList = {
    toggle() {},
  };
  scrollHeight = 0;
  clientHeight = 0;
  scrollTop = 0;
  isConnected = true;
  private rectTop = 0;
  private rectHeight = 0;
  private links: MockElement[] = [];

  constructor(tagName: string, opts?: { id?: string; top?: number; height?: number }) {
    super();
    this.tagName = tagName.toUpperCase();
    if (opts?.id) this.id = opts.id;
    if (opts?.top !== undefined) this.rectTop = opts.top;
    if (opts?.height !== undefined) this.rectHeight = opts.height;
  }

  setRectTop(top: number) {
    this.rectTop = top;
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  setAttribute(name: string, value: string) {
    this.attrs.set(name, value);
  }

  removeAttribute(name: string) {
    this.attrs.delete(name);
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }

  getBoundingClientRect() {
    return {
      top: this.rectTop,
      bottom: this.rectTop + this.rectHeight,
      height: this.rectHeight,
    };
  }

  setLinks(links: MockElement[]) {
    this.links = links;
  }

  querySelector(sel: string): MockElement | null {
    if (sel.includes(".rin-toc-list")) return this.links.length >= 0 ? this : null;
    return null;
  }

  querySelectorAll(sel: string): MockElement[] {
    if (sel.includes("a.rin-toc-link[href^='#']")) return this.links;
    return [];
  }

  contains() {
    return false;
  }

  scrollTo() {}
}

function createHarness(opts?: {
  innerHeight?: number;
  scrollHeight?: number;
  reducedMotion?: boolean;
  headerOffset?: number;
  hasProse?: boolean;
  hasDesktopToc?: boolean;
  hasMobileToc?: boolean;
}) {
  const innerHeight = opts?.innerHeight ?? 800;
  const headerOffset = opts?.headerOffset ?? 96;
  let scrollY = 0;
  const scrollCalls: Array<{ top: number; behavior: string }> = [];
  const replaceCalls: string[] = [];
  const observers: Array<{
    target: MockElement | null;
    disconnected: boolean;
    trigger: () => void;
  }> = [];
  let nextRafId = 1;
  const rafQueue = new Map<number, () => void>();
  let nextTimerId = 1;
  const timers = new Map<number, { fn: () => void; ms: number }>();

  const root = new MockElement("html");
  root.scrollHeight = opts?.scrollHeight ?? 10000;
  const doc = new MockEmitter();
  const win = new MockEmitter();

  const elementsById = new Map<string, MockElement>();
  let proseEl: MockElement | null = opts?.hasProse === false ? null : new MockElement("div");
  const dTocEl: MockElement | null =
    opts?.hasDesktopToc === false ? null : new MockElement("aside");
  const mTocEl: MockElement | null =
    opts?.hasMobileToc === false ? null : new MockElement("details");

  const documentObj = {
    documentElement: root,
    addEventListener: doc.addEventListener.bind(doc),
    removeEventListener: doc.removeEventListener.bind(doc),
    getElementById(id: string) {
      return elementsById.get(id) ?? null;
    },
    querySelector(sel: string) {
      if (sel === ".rin-prose") return proseEl;
      if (sel === ".classic-desktop-toc") return dTocEl;
      if (sel === ".classic-mobile-toc") return mTocEl;
      return null;
    },
    querySelectorAll() {
      return [];
    },
  };

  class MockResizeObserver {
    entry: { target: MockElement | null; disconnected: boolean; trigger: () => void };
    constructor(cb: () => void) {
      this.entry = {
        target: null,
        disconnected: false,
        trigger: () => {
          if (!this.entry.disconnected) cb();
        },
      };
      observers.push(this.entry);
    }
    observe(target: MockElement) {
      this.entry.target = target;
    }
    disconnect() {
      this.entry.disconnected = true;
    }
  }

  const windowObj = {
    get scrollY() {
      return scrollY;
    },
    set scrollY(v: number) {
      scrollY = v;
    },
    innerHeight,
    location: { hash: "" },
    history: {
      replaceState(_state: unknown, _title: string, url: string) {
        replaceCalls.push(url);
        windowObj.location.hash = url;
      },
    },
    matchMedia(q: string) {
      return {
        matches: q.includes("reduced-motion") ? Boolean(opts?.reducedMotion) : false,
        addEventListener() {},
      };
    },
    scrollTo(arg: { top: number; behavior: string }) {
      scrollCalls.push({ top: arg.top, behavior: arg.behavior });
      scrollY = arg.top;
    },
    addEventListener: win.addEventListener.bind(win),
    removeEventListener: win.removeEventListener.bind(win),
    cancelAnimationFrame(id: number) {
      rafQueue.delete(id);
    },
    ResizeObserver: MockResizeObserver,
  };

  const makeLink = (href: string) => {
    const a = new MockElement("a");
    a.setAttribute("href", href);
    return a;
  };

  const clickLink = (host: MockElement, link: MockElement) => {
    let prevented = false;
    host.emit("click", {
      target: {
        closest(sel: string) {
          return sel.includes("a.rin-toc-link") ? link : null;
        },
      },
      preventDefault() {
        prevented = true;
      },
    });
    return prevented;
  };

  const run = () => {
    const fn = new Function(
      "document",
      "window",
      "getComputedStyle",
      "requestAnimationFrame",
      "setTimeout",
      "clearTimeout",
      BODY_ENHANCE_SCRIPT,
    );
    fn(
      documentObj,
      windowObj,
      () => ({
        getPropertyValue(name: string) {
          return name === "--header-scroll-offset" ? `${headerOffset}px` : "";
        },
      }),
      (cb: () => void) => {
        const id = nextRafId++;
        rafQueue.set(id, cb);
        return id;
      },
      (cb: () => void, ms: number) => {
        const id = nextTimerId++;
        timers.set(id, { fn: cb, ms });
        return id;
      },
      (id: number) => {
        timers.delete(id);
      },
    );
  };

  const flushRaf = () => {
    const pending = [...rafQueue.values()];
    rafQueue.clear();
    for (const cb of pending) cb();
  };

  const flushTimers = () => {
    const pending = [...timers.values()];
    timers.clear();
    for (const t of pending) t.fn();
  };

  return {
    root,
    doc,
    win,
    windowObj,
    elementsById,
    dTocEl,
    mTocEl,
    setProse(el: MockElement | null) {
      proseEl = el;
    },
    scrollCalls,
    replaceCalls,
    observers,
    timers,
    makeLink,
    clickLink,
    run,
    flushRaf,
    flushTimers,
  };
}

describe("theme-classic TOC long-article jump resilience (#679)", () => {
  test("resolves raw and URI-decoded heading IDs and uses auto scroll on long jumps / smooth on short jumps", () => {
    const h = createHarness({ innerHeight: 800, scrollHeight: 12000, headerOffset: 96 });
    const rawHeading = new MockElement("h2", { id: "foo%20bar" });
    rawHeading.setRectTop(596); // delta = 500 <= 1600 -> smooth
    const decHeading = new MockElement("h2", { id: "中文标题" });
    decHeading.setRectTop(4096); // delta = 4000 > 1600 -> auto

    h.elementsById.set("foo%20bar", rawHeading);
    h.elementsById.set("中文标题", decHeading);

    const rawLink = h.makeLink("#foo%20bar");
    const decLink = h.makeLink(`#${encodeURIComponent("中文标题")}`);
    h.dTocEl!.setLinks([rawLink, decLink]);
    h.run();

    expect(h.clickLink(h.dTocEl!, rawLink)).toBe(true);
    expect(h.scrollCalls[0]).toEqual({ top: 500, behavior: "smooth" });
    expect(h.replaceCalls[0]).toBe("#foo%2520bar");

    expect(h.clickLink(h.dTocEl!, decLink)).toBe(true);
    expect(h.scrollCalls[1]).toEqual({ top: 4500, behavior: "auto" });
    expect(h.replaceCalls[1]).toBe(`#${encodeURIComponent("中文标题")}`);
  });

  test("uses auto scroll on short jumps when prefers-reduced-motion is enabled", () => {
    const h = createHarness({ innerHeight: 800, reducedMotion: true, headerOffset: 96 });
    const heading = new MockElement("h2", { id: "sec" });
    heading.setRectTop(396);
    h.elementsById.set("sec", heading);
    const link = h.makeLink("#sec");
    h.dTocEl!.setLinks([link]);
    h.run();

    h.clickLink(h.dTocEl!, link);
    expect(h.scrollCalls[0]).toEqual({ top: 300, behavior: "auto" });
  });

  test("closes mobile TOC before measuring target heading position", () => {
    const h = createHarness({ innerHeight: 800, headerOffset: 96 });
    const heading = new MockElement("h2", { id: "mobile-sec" });
    heading.setRectTop(3200);
    h.elementsById.set("mobile-sec", heading);
    h.mTocEl!.setAttribute("open", "");
    const origRemove = h.mTocEl!.removeAttribute.bind(h.mTocEl!);
    h.mTocEl!.removeAttribute = (name: string) => {
      origRemove(name);
      if (name === "open") heading.setRectTop(2996); // Simulate collapse shift of 204px
    };

    const link = h.makeLink("#mobile-sec");
    h.dTocEl!.setLinks([link]);
    h.run();

    expect(h.clickLink(h.mTocEl!, link)).toBe(true);
    expect(h.mTocEl!.hasAttribute("open")).toBe(false);
    expect(h.scrollCalls[0]).toEqual({ top: 2900, behavior: "auto" });
  });

  test("re-aligns on ResizeObserver and image load shifts >2px, cancels on user intent, and expires after ~2.2s", () => {
    const h = createHarness({ innerHeight: 800, scrollHeight: 15000, headerOffset: 96 });
    const heading = new MockElement("h2", { id: "late" });
    heading.setRectTop(4096);
    h.elementsById.set("late", heading);

    const link = h.makeLink("#late");
    h.dTocEl!.setLinks([link]);
    h.run();

    h.clickLink(h.dTocEl!, link);
    expect(h.scrollCalls).toEqual([{ top: 4000, behavior: "auto" }]);
    expect(h.observers.length).toBe(1);
    expect([...h.timers.values()][0]?.ms).toBe(2200);

    // Sub-2px shift is ignored.
    heading.setRectTop(97.5);
    h.observers[0]!.trigger();
    h.flushRaf();
    expect(h.scrollCalls.length).toBe(1);

    // Layout shift from ResizeObserver re-aligns with auto scroll.
    heading.setRectTop(796); // shifted down by 700px
    h.observers[0]!.trigger();
    h.flushRaf();
    expect(h.scrollCalls[1]).toEqual({ top: 4700, behavior: "auto" });

    // Image load capture also re-aligns.
    heading.setRectTop(346); // shifted down by 250px
    h.doc.emit("load", { target: { tagName: "IMG" } });
    h.flushRaf();
    expect(h.scrollCalls[2]).toEqual({ top: 4950, behavior: "auto" });

    // User wheel intent cancels watcher immediately and stops future re-alignment.
    h.win.emit("wheel", {});
    expect(h.observers[0]!.disconnected).toBe(true);
    expect(h.doc.count("load")).toBe(0);
    expect(h.win.count("wheel")).toBe(0);
    expect(h.timers.size).toBe(0);

    heading.setRectTop(996);
    h.observers[0]!.trigger();
    h.doc.emit("load", { target: { tagName: "IMG" } });
    h.flushRaf();
    expect(h.scrollCalls.length).toBe(3);
  });

  test("does not interrupt smooth scroll on no-op ResizeObserver and keeps active item locked until intent", () => {
    const h = createHarness({ innerHeight: 800, scrollHeight: 5000, headerOffset: 96 });
    const h1 = new MockElement("h2", { id: "first" });
    h1.setRectTop(100);
    const h2 = new MockElement("h2", { id: "second" });
    h2.setRectTop(696); // delta = 600 <= 1600 -> smooth
    h.elementsById.set("first", h1);
    h.elementsById.set("second", h2);
    const l1 = h.makeLink("#first");
    const l2 = h.makeLink("#second");
    h.dTocEl!.setLinks([l1, l2]);
    h.run();

    h.clickLink(h.dTocEl!, l2);
    expect(h.scrollCalls).toEqual([{ top: 600, behavior: "smooth" }]);
    expect(l2.getAttribute("aria-current")).toBe("location");

    // Simulate ResizeObserver firing mid-smooth-scroll with no layout shift.
    h.windowObj.scrollY = 200;
    h2.setRectTop(496); // 200 + 496 - 96 === 600 (unchanged target Y)
    h.observers[0]!.trigger();
    h.flushRaf();
    expect(h.scrollCalls.length).toBe(1);

    // Scroll event while lock is active does not overwrite active TOC link.
    h1.setRectTop(-100);
    h2.setRectTop(496);
    h.win.emit("scroll", {});
    h.flushRaf();
    expect(l2.getAttribute("aria-current")).toBe("location");

    // User wheel cancels lock so scroll-spy immediately resumes.
    h.win.emit("wheel", {});
    h.win.emit("scroll", {});
    h.flushRaf();
    expect(l1.getAttribute("aria-current")).toBe("location");
    expect(l2.getAttribute("aria-current")).toBeNull();
  });

  test("clamps settle scroll to max document scroll height without redundant calls", () => {
    const h = createHarness({ innerHeight: 800, scrollHeight: 2000, headerOffset: 96 });
    const heading = new MockElement("h2", { id: "bottom" });
    heading.setRectTop(1800); // raw target 1704, maxY = 1200
    h.elementsById.set("bottom", heading);
    const link = h.makeLink("#bottom");
    h.dTocEl!.setLinks([link]);
    h.run();

    h.clickLink(h.dTocEl!, link);
    expect(h.scrollCalls).toEqual([{ top: 1200, behavior: "auto" }]);

    // Heading shifts further down while scroll is already clamped at maxY = 1200.
    heading.setRectTop(800);
    h.observers[0]!.trigger();
    h.flushRaf();
    expect(h.scrollCalls.length).toBe(1);
  });

  test("cancels settle watcher on touchstart, pointerdown, keydown, and timeout expiry", () => {
    for (const intentEvent of ["touchstart", "pointerdown", "keydown", "timeout"] as const) {
      const h = createHarness({ innerHeight: 800, scrollHeight: 15000, headerOffset: 96 });
      const heading = new MockElement("h2", { id: "s" });
      heading.setRectTop(4096);
      h.elementsById.set("s", heading);
      const link = h.makeLink("#s");
      h.dTocEl!.setLinks([link]);
      h.run();

      h.clickLink(h.dTocEl!, link);
      expect(h.observers[0]!.disconnected).toBe(false);

      if (intentEvent === "timeout") {
        h.flushTimers();
      } else {
        h.win.emit(intentEvent, {});
      }
      expect(h.observers[0]!.disconnected).toBe(true);
      expect(h.doc.count("load")).toBe(0);
    }
  });

  test("re-binds TOC scroll-spy on rin:prose-unlocked without duplicating listeners", () => {
    const h = createHarness({ innerHeight: 800, scrollHeight: 5000, headerOffset: 96 });
    h.setProse(null);
    h.dTocEl!.setLinks([]);
    h.run();

    expect(h.win.count("scroll")).toBe(1);
    expect(h.dTocEl!.count("click")).toBe(1);

    // Unlock populates headings and TOC links dynamically.
    const h1 = new MockElement("h2", { id: "unlocked-1" });
    h1.setRectTop(50);
    const h2 = new MockElement("h2", { id: "unlocked-2" });
    h2.setRectTop(1200);
    h.elementsById.set("unlocked-1", h1);
    h.elementsById.set("unlocked-2", h2);
    const l1 = h.makeLink("#unlocked-1");
    const l2 = h.makeLink("#unlocked-2");
    h.dTocEl!.setLinks([l1, l2]);
    h.setProse(new MockElement("div"));

    h.doc.emit("rin:prose-unlocked", {});
    // Prior listeners were cleaned up before re-binding.
    expect(h.win.count("scroll")).toBe(1);
    expect(h.dTocEl!.count("click")).toBe(1);
    expect(l1.getAttribute("aria-current")).toBe("location");
    expect(l2.getAttribute("aria-current")).toBeNull();

    // Scroll updates active unlocked heading.
    h1.setRectTop(-1100);
    h2.setRectTop(100);
    h.win.emit("scroll", {});
    h.flushRaf();
    expect(l1.getAttribute("aria-current")).toBeNull();
    expect(l2.getAttribute("aria-current")).toBe("location");
  });
});
