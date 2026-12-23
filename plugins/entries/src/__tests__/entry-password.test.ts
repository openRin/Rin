import { afterEach, describe, expect, test } from "bun:test";
import { buildUpsertEntryPayload } from "../admin/entry-editor-helpers.ts";
import { mountEntryUnlockIsland } from "../island-unlock.ts";
import { hashEntryPassword, verifyEntryPassword } from "../server/entry-password.ts";

class MiniEl {
  tagName: string;
  id = "";
  className = "";
  href = "";
  title = "";
  type = "";
  value = "";
  disabled = false;
  hidden = false;
  innerHTML = "";
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  attributes = new Map<string, string>();
  children: MiniEl[] = [];
  listeners = new Map<string, Array<(ev: unknown) => unknown>>();
  replacedWith: MiniEl | null = null;
  focused = false;
  selected = false;

  constructor(tag: string) {
    this.tagName = tag.toLowerCase();
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === "class") this.className = value;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  removed = false;
  remove(): void {
    this.removed = true;
  }

  addEventListener(type: string, fn: (ev: unknown) => unknown): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  async submit(): Promise<void> {
    for (const fn of this.listeners.get("submit") ?? []) {
      await fn({ preventDefault() {} });
    }
  }

  dispatch(type: string): void {
    for (const fn of this.listeners.get(type) ?? []) {
      fn({ preventDefault() {} });
    }
  }

  focus(): void {
    this.focused = true;
  }

  select(): void {
    this.selected = true;
  }

  append(...nodes: MiniEl[]): void {
    this.children.push(...nodes);
  }

  appendChild(node: MiniEl): MiniEl {
    this.children.push(node);
    return node;
  }

  replaceChildren(...nodes: MiniEl[]): void {
    this.children = nodes.flatMap((n) => (n.tagName === "fragment" ? n.children : [n]));
  }

  replaceWith(node: MiniEl): void {
    this.replacedWith = node;
  }

  querySelector(selector: string): MiniEl | null {
    for (const child of this.children) {
      if (matchesSelector(child, selector)) return child;
      const nested = child.querySelector(selector);
      if (nested) return nested;
    }
    return null;
  }

  private _text = "";
  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this.children.map((c) => c.textContent).join("");
  }
  set textContent(val: string) {
    this._text = val;
    this.children = [];
  }
}

function matchesSelector(el: MiniEl, selector: string): boolean {
  if (selector === "[data-rin-unlock-form]") return el.attributes.has("data-rin-unlock-form");
  if (selector === "[data-rin-unlock-input]") return el.attributes.has("data-rin-unlock-input");
  if (selector === "[data-rin-unlock-toggle]") return el.attributes.has("data-rin-unlock-toggle");
  if (selector === 'input[type="password"]')
    return el.tagName === "input" && el.type === "password";
  if (selector === 'button[type="submit"]') return el.tagName === "button" && el.type === "submit";
  if (selector === "[data-rin-unlock-error]") return el.attributes.has("data-rin-unlock-error");
  if (selector === "[data-rin-toc-list]") return el.attributes.has("data-rin-toc-list");
  if (selector === "[data-rin-ai-summary-body]")
    return el.attributes.has("data-rin-ai-summary-body");
  return false;
}

const origDocument = globalThis.document;
const origWindow = globalThis.window;
const origFetch = globalThis.fetch;
const origSessionStorage = globalThis.sessionStorage;

function installUnlockDom(options: {
  slug: string;
  locale?: string;
  cookie?: string;
  initialSession?: Record<string, string>;
  withEnhanceHook?: boolean;
  withToggle?: boolean;
}) {
  const container = new MiniEl("div");
  container.dataset.slug = options.slug;
  if (options.locale) container.dataset.locale = options.locale;

  const form = new MiniEl("form");
  form.setAttribute("data-rin-unlock-form", "");
  const input = new MiniEl("input");
  input.type = "password";
  input.setAttribute("data-rin-unlock-input", "");
  let toggleBtn: MiniEl | null = null;
  if (options.withToggle) {
    toggleBtn = new MiniEl("button");
    toggleBtn.type = "button";
    toggleBtn.setAttribute("data-rin-unlock-toggle", "");
    toggleBtn.setAttribute("data-show-label", "Show password");
    toggleBtn.setAttribute("data-hide-label", "Hide password");
    toggleBtn.setAttribute("aria-label", "Show password");
    toggleBtn.setAttribute("aria-pressed", "false");
    form.append(toggleBtn);
  }
  const btn = new MiniEl("button");
  btn.type = "submit";
  btn.textContent = "Unlock";
  form.append(input, btn);

  const errorEl = new MiniEl("p");
  errorEl.setAttribute("data-rin-unlock-error", "");
  errorEl.hidden = true;
  container.append(form, errorEl);

  const tocAside = new MiniEl("aside");
  tocAside.id = "rin-toc";
  tocAside.hidden = true;
  const tocList = new MiniEl("ul");
  tocList.setAttribute("data-rin-toc-list", "");
  tocAside.append(tocList);

  const tocSpacer = new MiniEl("div");
  tocSpacer.hidden = true;

  const aiBox = new MiniEl("aside");
  aiBox.hidden = true;
  const aiBody = new MiniEl("p");
  aiBody.setAttribute("data-rin-ai-summary-body", "");
  aiBox.append(aiBody);

  const marker = new MiniEl("div");
  marker.hidden = true;
  marker.setAttribute("data-rin-prose-enhance", "");

  const enhancerScript = new MiniEl("script");
  enhancerScript.setAttribute("type", "module");
  enhancerScript.setAttribute("src", "/assets/enhancer-test.js");

  const beaconEl = new MiniEl("span");
  beaconEl.setAttribute("data-rin-beacon-url", "/api/v1/analytics/visit");

  const beaconMeta = new MiniEl("meta");
  beaconMeta.setAttribute("name", "rin-beacon-url");

  const body = new MiniEl("body");
  const dispatchedEvents: Array<{ type: string; detail: unknown }> = [];
  const store = new Map<string, string>(Object.entries(options.initialSession ?? {}));

  const mockDoc = {
    cookie: options.cookie ?? "",
    documentElement: { lang: options.locale ?? "en" },
    body,
    createElement: (tag: string) => new MiniEl(tag),
    createDocumentFragment: () => new MiniEl("fragment"),
    getElementById: (id: string) => (id === "rin-toc" ? tocAside : null),
    querySelector: (sel: string) => {
      if (sel === '[data-rin-island="entry-unlock"][data-slug]') return container;
      if (sel === "[data-rin-toc-spacer]") return tocSpacer;
      if (sel === "[data-rin-ai-summary]") return aiBox;
      if (sel === "[data-rin-prose-enhance]") return marker;
      if (sel === 'meta[name="rin-beacon-url"]') return beaconMeta;
      return null;
    },
    querySelectorAll: (sel: string) => {
      if (sel === 'script[type="module"][src]') return [enhancerScript];
      if (sel === "[data-rin-beacon-url]") return [beaconEl];
      return [];
    },
    dispatchEvent: (ev: CustomEvent) => {
      dispatchedEvents.push({ type: ev.type, detail: ev.detail });
      return true;
    },
  };

  const enhancedTargets: unknown[] = [];
  const mockWin =
    options.withEnhanceHook === false
      ? {}
      : {
          __rinEnhanceProse: (el: unknown) => {
            enhancedTargets.push(el);
          },
        };

  const mockSessionStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  };

  Object.defineProperty(globalThis, "document", {
    value: mockDoc,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "window", {
    value: mockWin,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "sessionStorage", {
    value: mockSessionStorage,
    configurable: true,
    writable: true,
  });

  return {
    container,
    form,
    input,
    toggleBtn,
    btn,
    errorEl,
    tocAside,
    tocList,
    tocSpacer,
    aiBox,
    aiBody,
    marker,
    beaconEl,
    beaconMeta,
    dispatchedEvents,
    enhancedTargets,
    store,
  };
}

afterEach(() => {
  Object.defineProperty(globalThis, "document", {
    value: origDocument,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "window", {
    value: origWindow,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "sessionStorage", {
    value: origSessionStorage,
    configurable: true,
    writable: true,
  });
  globalThis.fetch = origFetch;
});

describe("entry-password scrypt helper", () => {
  test("hashes with random 16-byte salt and verifies in constant time", async () => {
    const hash1 = await hashEntryPassword("my-secret-pass");
    const hash2 = await hashEntryPassword("my-secret-pass");

    expect(hash1).not.toBe("my-secret-pass");
    expect(hash1).not.toBe(hash2);
    expect(hash1).toMatch(/^[0-9a-f]{32}:[0-9a-f]{64}$/);

    expect(await verifyEntryPassword("my-secret-pass", hash1)).toBe(true);
    expect(await verifyEntryPassword("my-secret-pass", hash2)).toBe(true);
    expect(await verifyEntryPassword("wrong-pass", hash1)).toBe(false);
    expect(await verifyEntryPassword("", hash1)).toBe(false);
    expect(await verifyEntryPassword("my-secret-pass", "not-a-valid-hash")).toBe(false);
    expect(await verifyEntryPassword("my-secret-pass", "abcd:1234")).toBe(false);
  });
});

describe("buildUpsertEntryPayload password fields", () => {
  const base = {
    slug: "secret-post",
    type: "post" as const,
    status: "published" as const,
    pinned: false,
    listed: true,
    coverImage: "",
    tagsText: "",
    translations: [
      { locale: "en" as const, title: "Secret", summary: "", aiSummary: "", contentMd: "Body" },
    ],
  };

  test("omits password when unchanged, sets when provided, and clears when clearPassword is true", () => {
    const unchanged = buildUpsertEntryPayload({
      ...base,
      hasPassword: true,
      password: "",
      clearPassword: false,
      passwordHint: "keep hint",
    });
    expect(unchanged.password).toBeUndefined();
    expect(unchanged.passwordHint).toBe("keep hint");

    const setNew = buildUpsertEntryPayload({
      ...base,
      hasPassword: false,
      password: "open-sesame",
      passwordHint: "  cave phrase  ",
    });
    expect(setNew.password).toBe("open-sesame");
    expect(setNew.passwordHint).toBe("cave phrase");

    const cleared = buildUpsertEntryPayload({
      ...base,
      hasPassword: true,
      password: "ignored",
      clearPassword: true,
      passwordHint: "ignored",
    });
    expect(cleared.password).toBeNull();
    expect(cleared.passwordHint).toBeNull();
  });
});

describe("entry-unlock island", () => {
  test("unlocks on form submit, replaces lock UI in-place, populates TOC & AI summary, and runs enhancer", async () => {
    const dom = installUnlockDom({ slug: "vip-post", locale: "en" });
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as { password?: string };
      if (parsed.password !== "correct-horse") {
        return new Response(
          JSON.stringify({ error: { code: "FORBIDDEN", message: "Incorrect password" } }),
          { status: 403, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          ok: true,
          renderedHtml: '<h2 id="intro">Intro</h2><p>Unlocked content</p>',
          toc: [
            { id: "intro", text: "Intro", depth: 2 },
            { id: "details", text: "Details", depth: 3 },
          ],
          features: { hasCode: true, hasMath: false, hasMermaid: true, hasImages: false },
          summary: "Unlocked summary",
          aiSummary: "Unlocked AI summary",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    await mountEntryUnlockIsland(dom.container as unknown as HTMLElement);

    // Wrong password shows error and re-enables controls
    dom.input.value = "wrong";
    await dom.form.submit();
    expect(dom.errorEl.hidden).toBe(false);
    expect(dom.errorEl.textContent).toBe("Incorrect password");
    expect(dom.input.disabled).toBe(false);
    expect(dom.container.replacedWith).toBeNull();

    // Correct password unlocks in-place with generic .rin-prose class
    dom.input.value = "correct-horse";
    await dom.form.submit();
    expect(dom.container.replacedWith).not.toBeNull();
    expect(dom.container.replacedWith?.className).toBe("rin-prose");
    expect(dom.container.replacedWith?.innerHTML).toBe(
      '<h2 id="intro">Intro</h2><p>Unlocked content</p>',
    );
    expect(dom.tocAside.hidden).toBe(false);
    expect(dom.tocSpacer.hidden).toBe(false);
    expect(dom.tocList.children).toHaveLength(2);
    expect(dom.aiBox.hidden).toBe(false);
    expect(dom.aiBody.textContent).toBe("Unlocked AI summary");
    expect(dom.marker.dataset.hasCode).toBe("true");
    expect(dom.marker.dataset.hasMermaid).toBe("true");
    // Legacy __rinEnhanceProse global hook is no longer called; enhancers listen to rin:prose-unlocked
    expect(dom.enhancedTargets).toHaveLength(0);
    expect(dom.dispatchedEvents).toHaveLength(1);
    expect(dom.dispatchedEvents[0]?.type).toBe("rin:prose-unlocked");
    const detail = dom.dispatchedEvents[0]?.detail as {
      container: unknown;
      slug: string;
      features: Record<string, boolean>;
      toc: unknown[];
    };
    expect(detail.container).toBe(dom.container.replacedWith);
    expect(detail.slug).toBe("vip-post");
    expect(detail.features.hasCode).toBe(true);
    expect(detail.features.hasMermaid).toBe(true);
    expect(detail.toc).toHaveLength(2);
    expect(dom.store.get("rin_entry_unlock:vip-post")).toBe("correct-horse");
    expect(dom.input.value).toBe("");
  });

  test("stale cached password clears storage, falls through to admin auto-unlock, and leaves beacons intact", async () => {
    const dom = installUnlockDom({
      slug: "rotated-post",
      locale: "en",
      cookie: "rin_logged_in=1",
      initialSession: { "rin_entry_unlock:rotated-post": "old-pass" },
      withEnhanceHook: false,
    });
    const bodies: unknown[] = [];
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as {
        password?: string;
        autoUnlock?: boolean;
      };
      bodies.push(parsed);
      if (parsed.password === "old-pass") {
        return new Response(
          JSON.stringify({ error: { code: "FORBIDDEN", message: "Incorrect password" } }),
          { status: 403, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          ok: true,
          renderedHtml: '<pre data-language="ts"><code>const x = 1;</code></pre>',
          toc: [],
          features: { hasCode: false, hasMath: false, hasMermaid: false, hasImages: false },
          summary: "",
          aiSummary: null,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    await mountEntryUnlockIsland(dom.container as unknown as HTMLElement);
    expect(bodies).toEqual([{ password: "old-pass" }, { autoUnlock: true }]);
    expect(dom.store.has("rin_entry_unlock:rotated-post")).toBe(false);
    expect(dom.container.replacedWith?.innerHTML).toContain('data-language="ts"');
    // HTML fallback detected <pre> even though features.hasCode was false
    expect(dom.marker.dataset.hasCode).toBe("true");
    // Analytics beacon markers are untouched because enhancer module is no longer re-imported with ?rin_unlock=1
    expect(dom.beaconEl.getAttribute("data-rin-beacon-url")).toBe("/api/v1/analytics/visit");
    expect(dom.beaconMeta.removed).toBe(false);
    expect(dom.dispatchedEvents).toHaveLength(1);
    expect(dom.dispatchedEvents[0]?.type).toBe("rin:prose-unlocked");
  });

  test("does not contain legacy theme-specific selectors or __rinEnhanceProse / ?rin_unlock=1 hacks", async () => {
    const unlockSrc = await Bun.file(new URL("../island-unlock.ts", import.meta.url)).text();
    expect(unlockSrc).not.toContain("__rinEnhanceProse");
    expect(unlockSrc).not.toContain("rin_unlock=1");
    expect(unlockSrc).not.toContain("data-rin-beacon-url");
    expect(unlockSrc).not.toContain(".classic-ai-summary-body");
    expect(unlockSrc).not.toContain(".classic-toc-list");
    expect(unlockSrc).not.toContain("classic-prose");

    const previewSrc = await Bun.file(
      new URL("../admin/SiteFooterPreview.vue", import.meta.url),
    ).text();
    expect(previewSrc).toContain("rin-footer-preview-root");
    expect(previewSrc).not.toContain("classic-footer-custom");
  });

  test("auto-unlocks via sessionStorage or signed-in admin cookie", async () => {
    const dom = installUnlockDom({
      slug: "admin-preview",
      locale: "zh-CN",
      cookie: "rin_logged_in=1",
    });
    const bodies: unknown[] = [];
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? "{}")));
      return new Response(
        JSON.stringify({
          ok: true,
          renderedHtml: "<p>Admin auto-unlocked</p>",
          toc: [],
          features: { hasCode: false, hasMath: false, hasMermaid: false, hasImages: false },
          summary: "",
          aiSummary: null,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    await mountEntryUnlockIsland(dom.container as unknown as HTMLElement);
    expect(bodies).toEqual([{ autoUnlock: true }]);
    expect(dom.container.replacedWith?.innerHTML).toBe("<p>Admin auto-unlocked</p>");
  });

  test("toggles password visibility, sets invalid/shake on failure, and clears on input", async () => {
    const dom = installUnlockDom({ slug: "toggle-post", locale: "en", withToggle: true });
    let resolveFetch!: (res: Response) => void;
    globalThis.fetch = (() =>
      new Promise<Response>((resolve) => {
        resolveFetch = resolve;
      })) as unknown as typeof fetch;

    await mountEntryUnlockIsland(dom.container as unknown as HTMLElement);
    expect(dom.toggleBtn).not.toBeNull();
    const toggleBtn = dom.toggleBtn!;

    // Toggle show -> hide
    toggleBtn.dispatch("click");
    expect(dom.input.type).toBe("text");
    expect(toggleBtn.getAttribute("aria-pressed")).toBe("true");
    expect(toggleBtn.getAttribute("aria-label")).toBe("Hide password");

    toggleBtn.dispatch("click");
    expect(dom.input.type).toBe("password");
    expect(toggleBtn.getAttribute("aria-pressed")).toBe("false");
    expect(toggleBtn.getAttribute("aria-label")).toBe("Show password");

    // Busy state disables toggle while request is in flight
    dom.input.value = "wrong-pass";
    const pendingSubmit = dom.form.submit();
    expect(toggleBtn.disabled).toBe(true);

    resolveFetch(
      new Response(
        JSON.stringify({ error: { code: "FORBIDDEN", message: "Incorrect password" } }),
        { status: 403, headers: { "Content-Type": "application/json" } },
      ),
    );
    await pendingSubmit;

    expect(toggleBtn.disabled).toBe(false);
    expect(dom.input.getAttribute("aria-invalid")).toBe("true");
    expect(dom.form.getAttribute("data-rin-unlock-shake")).toBe("1");
    expect(dom.errorEl.hidden).toBe(false);

    // Typing clears invalid state, shake attribute, and error message
    dom.input.dispatch("input");
    expect(dom.input.getAttribute("aria-invalid")).toBeNull();
    expect(dom.form.getAttribute("data-rin-unlock-shake")).toBeNull();
    expect(dom.errorEl.hidden).toBe(true);
    expect(dom.errorEl.textContent).toBe("");
  });
});
