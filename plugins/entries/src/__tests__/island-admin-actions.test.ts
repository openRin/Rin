import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { hasLoggedInCookie, mountEntryAdminActionsIsland } from "../island-admin-actions.ts";

class MiniNode {}

class MiniElement extends MiniNode {
  tagName: string;
  className = "";
  href = "";
  type = "";
  disabled = false;
  dataset: Record<string, string> = {};
  attributes = new Map<string, string>();
  children: Array<MiniElement | string> = [];
  listeners = new Map<string, Array<(ev: unknown) => unknown>>();

  constructor(tag: string) {
    super();
    this.tagName = tag.toLowerCase();
  }

  remove(): void {}

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === "class") this.className = value;
    if (name === "href") this.href = value;
    if (name === "type") this.type = value;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  addEventListener(type: string, fn: (ev: unknown) => unknown): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  async click(): Promise<void> {
    for (const fn of this.listeners.get("click") ?? []) {
      await fn({});
    }
  }

  append(...nodes: Array<MiniElement | string>): void {
    this.children.push(...nodes);
  }

  appendChild(node: MiniElement): MiniElement {
    this.children.push(node);
    return node;
  }

  replaceChildren(...nodes: Array<MiniElement | string>): void {
    this.children = [...nodes];
  }

  get textContent(): string {
    return this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join("");
  }

  set textContent(val: string) {
    this.children = val ? [val] : [];
  }
}

const origDocument = globalThis.document;
const origFetch = globalThis.fetch;
const origNode = globalThis.Node;

function installMockDom(options: {
  cookie: string;
  lang?: string;
  entryId?: string;
  pinned?: string;
}) {
  const container = new MiniElement("span");
  if (options.entryId !== undefined) container.dataset.entryId = options.entryId;
  if (options.pinned !== undefined) container.dataset.entryPinned = options.pinned;
  const body = new MiniElement("body");
  body.append(container);

  const mockDoc = {
    cookie: options.cookie,
    documentElement: { lang: options.lang ?? "zh-CN" },
    body,
    createElement: (tag: string) => new MiniElement(tag),
    createElementNS: (_ns: string, tag: string) => new MiniElement(tag),
    createTextNode: (text: string) => text,
    querySelector: (sel: string) => {
      if (sel === "[data-rin-entry-admin-actions]") return container;
      return null;
    },
  };
  Object.defineProperty(globalThis, "Node", {
    value: MiniNode,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "document", {
    value: mockDoc,
    configurable: true,
    writable: true,
  });
  return { container, mockDoc };
}

afterEach(() => {
  Object.defineProperty(globalThis, "Node", {
    value: origNode,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "document", {
    value: origDocument,
    configurable: true,
    writable: true,
  });
  globalThis.fetch = origFetch;
});

describe("entries admin quick actions island (#611)", () => {
  test("hasLoggedInCookie detects rin_logged_in hint cookie accurately", () => {
    expect(hasLoggedInCookie("")).toBe(false);
    expect(hasLoggedInCookie("theme=dark; foo=bar")).toBe(false);
    expect(hasLoggedInCookie("foo=bar; rin_logged_in=1; baz=qux")).toBe(true);
    expect(hasLoggedInCookie("rin_logged_in=1")).toBe(true);
  });

  test("anonymous visitor without rin_logged_in cookie makes zero fetch calls and zero DOM changes", async () => {
    const { container } = installMockDom({ cookie: "theme=dark", entryId: "42", pinned: "0" });
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      return new Response("{}");
    }) as unknown as typeof fetch;

    await mountEntryAdminActionsIsland(undefined, { locale: "zh-CN" });

    expect(fetchCalls).toBe(0);
    expect(container.children).toHaveLength(0);
    expect(container.dataset.rinAdminActionsMounted).toBeUndefined();
  });

  test("logged-in non-admin user renders nothing", async () => {
    const { container } = installMockDom({
      cookie: "rin_logged_in=1",
      entryId: "42",
      pinned: "0",
    });
    const urls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return new Response(JSON.stringify({ user: { id: 2, role: "member", username: "reader" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    await mountEntryAdminActionsIsland(undefined, { locale: "en" });

    expect(urls).toEqual(["/api/v1/auth/me"]);
    expect(container.children).toHaveLength(0);
  });

  test("logged-in admin renders Edit link & toggles Pin via PATCH /api/v1/admin/entries/:id with rollback on failure", async () => {
    const { container } = installMockDom({
      cookie: "rin_logged_in=1",
      entryId: "42",
      pinned: "0",
    });
    const requests: Array<{ url: string; method: string; body?: string }> = [];
    let shouldFailPatch = false;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      requests.push({
        url,
        method,
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      if (url === "/api/v1/auth/me") {
        return new Response(JSON.stringify({ user: { id: 1, role: "admin", username: "xeu" } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url === "/api/v1/admin/entries/42" && method === "PATCH") {
        if (shouldFailPatch) {
          return new Response(JSON.stringify({ error: { message: "boom" } }), { status: 500 });
        }
        return new Response(JSON.stringify({ ok: true, id: 42, pinned: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    await mountEntryAdminActionsIsland(undefined, { locale: "zh-CN" });

    expect(container.children).toHaveLength(2);
    const editLink = container.children[0] as MiniElement;
    const pinBtn = container.children[1] as MiniElement;

    expect(editLink.tagName).toBe("a");
    expect(editLink.href).toBe("/admin/entries/42");
    expect(editLink.textContent).toBe("编辑");

    expect(pinBtn.tagName).toBe("button");
    expect(pinBtn.textContent).toBe("置顶");
    expect(pinBtn.dataset.pinned).toBe("0");

    // Click to pin -> PATCH { pinned: true }
    await pinBtn.click();
    const patchRequests = requests.filter((r) => r.method === "PATCH");
    expect(patchRequests[0]).toEqual({
      url: "/api/v1/admin/entries/42",
      method: "PATCH",
      body: JSON.stringify({ pinned: true }),
    });
    expect(container.dataset.entryPinned).toBe("1");
    expect(pinBtn.dataset.pinned).toBe("1");
    expect(pinBtn.textContent).toBe("取消置顶");
    expect(pinBtn.disabled).toBe(false);

    // Click again while server fails -> reverts back to pinned ("1" / 取消置顶)
    shouldFailPatch = true;
    await pinBtn.click();
    const patchRequestsAfter = requests.filter((r) => r.method === "PATCH");
    expect(patchRequestsAfter[1]).toEqual({
      url: "/api/v1/admin/entries/42",
      method: "PATCH",
      body: JSON.stringify({ pinned: false }),
    });
    expect(container.dataset.entryPinned).toBe("1");
    expect(pinBtn.dataset.pinned).toBe("1");
    expect(pinBtn.textContent).toBe("取消置顶");
    expect(pinBtn.disabled).toBe(false);
  });

  test("syncs live pinned state from admin API when cached/mirrored SSR HTML is stale", async () => {
    const { container } = installMockDom({
      cookie: "rin_logged_in=1",
      entryId: "42",
      pinned: "0",
    });
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/v1/auth/me") {
        return new Response(JSON.stringify({ user: { id: 1, role: "admin", username: "xeu" } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url === "/api/v1/admin/entries/42?includeRenderedHtml=0") {
        return new Response(JSON.stringify({ id: 42, pinned: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    await mountEntryAdminActionsIsland(undefined, { locale: "zh-CN" });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    const pinBtn = container.children[1] as MiniElement;
    expect(container.dataset.entryPinned).toBe("1");
    expect(pinBtn.dataset.pinned).toBe("1");
    expect(pinBtn.getAttribute("aria-pressed")).toBe("true");
    expect(pinBtn.textContent).toBe("取消置顶");
  });

  test("styles.less avoids :where() so <button> matches <a> pill styling against reset.less", () => {
    const less = readFileSync(new URL("../styles.less", import.meta.url), "utf-8");
    expect(less).toContain(".rin-entry-admin-action {");
    expect(less).not.toContain(":where(");
  });
});
