import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  clearEmbedPreviewCache,
  type EmbedPreviewResponse,
  mountReadOnlyEmbed,
  sanitizeEmbedFragment,
  useEmbedPreview,
} from "../lib/use-embed-preview.ts";

interface FakeAttr {
  name: string;
  value: string;
}

interface FakeNode {
  nodeType: number;
  tagName: string;
  className: string;
  attrs: Map<string, string>;
  attributes: FakeAttr[];
  dataset: Record<string, string>;
  childNodes: FakeNode[];
  children: FakeNode[];
  firstChild: FakeNode | null;
  parentNode: FakeNode | null;
  innerHTML: string;
  textContent: string;
  isConnected: boolean;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  appendChild(child: FakeNode): void;
  insertBefore(child: FakeNode, refNode: FakeNode): void;
  replaceChildren(...next: FakeNode[]): void;
  querySelectorAll(selector: string): FakeNode[];
  remove(): void;
}

function syncNodeRefs(el: FakeNode): void {
  el.children = el.childNodes;
  el.firstChild = el.childNodes[0] ?? null;
  el.attributes = Array.from(el.attrs.entries(), ([name, value]) => ({ name, value }));
}

function makeFakeElement(tagName: string, dataset: Record<string, string> = {}): FakeNode {
  const el: FakeNode = {
    nodeType: tagName === "#text" ? 3 : 1,
    tagName: tagName.toUpperCase(),
    className: "",
    attrs: new Map(),
    attributes: [],
    dataset: { ...dataset },
    childNodes: [],
    children: [],
    firstChild: null,
    parentNode: null,
    innerHTML: "",
    textContent: "",
    isConnected: true,
    setAttribute(name, value) {
      el.attrs.set(name, value);
      syncNodeRefs(el);
    },
    getAttribute(name) {
      return el.attrs.get(name) ?? null;
    },
    removeAttribute(name) {
      el.attrs.delete(name);
      syncNodeRefs(el);
    },
    appendChild(child) {
      if (child.parentNode) {
        child.parentNode.childNodes = child.parentNode.childNodes.filter((n) => n !== child);
        syncNodeRefs(child.parentNode);
      }
      child.parentNode = el;
      el.childNodes.push(child);
      syncNodeRefs(el);
    },
    insertBefore(child, refNode) {
      if (child.parentNode) {
        child.parentNode.childNodes = child.parentNode.childNodes.filter((n) => n !== child);
        syncNodeRefs(child.parentNode);
      }
      child.parentNode = el;
      const idx = el.childNodes.indexOf(refNode);
      if (idx === -1) el.childNodes.push(child);
      else el.childNodes.splice(idx, 0, child);
      syncNodeRefs(el);
    },
    replaceChildren(...next) {
      el.childNodes = [];
      for (const n of next) {
        n.parentNode = el;
        el.childNodes.push(n);
      }
      syncNodeRefs(el);
    },
    querySelectorAll(selector) {
      if (selector === ".rin-embed[data-rin-embed][data-rin-embed-key]") {
        return el.childNodes.filter((c) => Boolean(c.dataset.rinEmbed && c.dataset.rinEmbedKey));
      }
      return el.childNodes.filter((c) => c.tagName.toLowerCase() === selector.toLowerCase());
    },
    remove() {
      if (!el.parentNode) return;
      el.parentNode.childNodes = el.parentNode.childNodes.filter((n) => n !== el);
      syncNodeRefs(el.parentNode);
      el.parentNode = null;
    },
  };
  return el;
}

const VOID_TAGS = new Set(["img", "br", "hr", "source", "input", "meta", "link", "base"]);

function parseMiniHtml(html: string): FakeNode[] {
  const root = makeFakeElement("fragment");
  const stack: FakeNode[] = [root];
  const tokenRe = /<\/?([a-zA-Z0-9-]+)((?:"[^"]*"|'[^']*'|[^"'>])*)>|([^<]+)/g;
  const attrRe = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

  for (let match = tokenRe.exec(html); match !== null; match = tokenRe.exec(html)) {
    const raw = match[0];
    const tag = match[1];
    const attrText = match[2] ?? "";
    const text = match[3];
    const current = stack[stack.length - 1]!;

    if (text !== undefined) {
      if (text.length > 0) {
        const textNode = makeFakeElement("#text");
        textNode.textContent = text;
        current.appendChild(textNode);
      }
      continue;
    }
    if (!tag) continue;
    const lowerTag = tag.toLowerCase();
    if (raw.startsWith("</")) {
      for (let i = stack.length - 1; i >= 1; i -= 1) {
        if (stack[i]!.tagName.toLowerCase() === lowerTag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    const el = makeFakeElement(lowerTag);
    for (let attr = attrRe.exec(attrText); attr !== null; attr = attrRe.exec(attrText)) {
      const name = attr[1];
      if (!name) continue;
      const value = attr[2] ?? attr[3] ?? attr[4] ?? "";
      el.setAttribute(name, value);
    }
    attrRe.lastIndex = 0;
    current.appendChild(el);
    if (!raw.endsWith("/>") && !VOID_TAGS.has(lowerTag)) {
      stack.push(el);
    }
  }
  return root.childNodes;
}

const origDocument = globalThis.document;

beforeEach(() => {
  clearEmbedPreviewCache();
  globalThis.document = {
    createElement(tag: string) {
      if (tag === "template") {
        const content = makeFakeElement("fragment");
        const tpl = {
          _html: "",
          content,
          get innerHTML() {
            return tpl._html;
          },
          set innerHTML(val: string) {
            tpl._html = val;
            content.replaceChildren(...parseMiniHtml(val));
          },
        };
        return tpl;
      }
      return makeFakeElement(tag);
    },
  } as unknown as Document;
});

afterEach(() => {
  globalThis.document = origDocument;
  clearEmbedPreviewCache();
});

function collectElements(root: FakeNode): FakeNode[] {
  const out: FakeNode[] = [];
  const walk = (node: FakeNode) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 1) {
        out.push(child);
        walk(child);
      }
    }
  };
  walk(root);
  return out;
}

describe("useEmbedPreview", () => {
  test("mountReadOnlyEmbed wraps HTML in inert shell, sanitizes strictly, and handles missing state", () => {
    const el = makeFakeElement("div", { rinEmbed: "download", rinEmbedKey: "kit" });
    mountReadOnlyEmbed(
      el as unknown as HTMLElement,
      "zh-CN|download:kit",
      [
        "<script>alert(1)</script>",
        "<style>body{display:none}</style>",
        '<iframe src="https://evil.test"></iframe>',
        '<svg onload="alert(1)" viewBox="0 0 24 24"><script>alert(1)</script><foreignObject><img onerror="alert(1)"></foreignObject><animate attributeName="href" to="javascript:alert(1)" /><use href="https://evil.test/s.svg#i" /><path d="M1 1" onclick="alert(1)" fill="url(https://evil.test/x)" /><circle cx="12" cy="12" r="5" /></svg>',
        '<img src="https://ok.example/a.png" onerror="alert(1)" style="color:red; position:fixed; background:url(https://evil.test/a.png)" alt="cover" />',
        '<a href="javascript:alert(1)" data-onclick="bad" rel="noopener">bad</a>',
        '<a href="//evil.test/path">proto</a>',
        '<a href="/downloads/kit">good</a>',
        '<section class="card"><blink>Kit</blink></section>',
      ].join(""),
      "Missing",
    );

    expect(el.dataset.rinEmbedState).toBe("ready");
    expect(el.dataset.rinEmbedResolved).toBe("zh-CN|download:kit");
    expect(el.children.length).toBe(1);
    const shell = el.children[0]!;
    expect(shell.className).toBe("rin-embed-preview-shell");
    expect(shell.getAttribute("inert")).toBe("");
    expect(shell.getAttribute("aria-disabled")).toBe("true");

    const frag = shell.children[0]!;
    const allEls = collectElements(frag);
    const tags = allEls.map((n) => n.tagName.toLowerCase());
    expect(tags).not.toContain("script");
    expect(tags).not.toContain("style");
    expect(tags).not.toContain("iframe");
    expect(tags).not.toContain("foreignobject");
    expect(tags).not.toContain("animate");
    expect(tags).not.toContain("use");
    expect(tags).not.toContain("blink");
    expect(tags).toContain("svg");
    expect(tags).toContain("path");
    expect(tags).toContain("circle");
    expect(tags).toContain("img");
    expect(tags).toContain("section");

    const svg = allEls.find((n) => n.tagName === "SVG")!;
    expect(svg.getAttribute("viewBox")).toBe("0 0 24 24");
    expect(svg.getAttribute("onload")).toBeNull();

    const path = allEls.find((n) => n.tagName === "PATH")!;
    expect(path.getAttribute("d")).toBe("M1 1");
    expect(path.getAttribute("onclick")).toBeNull();
    expect(path.getAttribute("fill")).toBeNull();

    const circle = allEls.find((n) => n.tagName === "CIRCLE")!;
    expect(circle.getAttribute("cx")).toBe("12");
    expect(circle.getAttribute("cy")).toBe("12");
    expect(circle.getAttribute("r")).toBe("5");

    const img = allEls.find((n) => n.tagName === "IMG")!;
    expect(img.getAttribute("src")).toBe("https://ok.example/a.png");
    expect(img.getAttribute("alt")).toBe("cover");
    expect(img.getAttribute("onerror")).toBeNull();
    expect(img.getAttribute("style")).toBeNull();

    const links = allEls.filter((n) => n.tagName === "A");
    expect(links[0]!.getAttribute("href")).toBeNull();
    expect(links[0]!.getAttribute("data-onclick")).toBeNull();
    expect(links[0]!.getAttribute("rel")).toBe("noopener");
    expect(links[1]!.getAttribute("href")).toBeNull();
    expect(links[2]!.getAttribute("href")).toBe("/downloads/kit");

    // Verify direct sanitizeEmbedFragment handles unsafe srcset, data: URLs, and escaped/dangerous styles.
    const fragDirect = makeFakeElement("fragment");
    fragDirect.replaceChildren(
      ...parseMiniHtml(
        [
          '<img srcset="https://ok.example/1.png 1x, data:image/svg+xml,<svg/> 2x" src="data:text/html,hi" />',
          '<span style="color: red; position: fixed; width: 45%; --dl-brand: #059669">ok</span>',
          '<span style="background: \\75rl(https://evil.test/x)">escaped</span>',
          '<span style="width: expression(alert(1))">expr</span>',
        ].join(""),
      ),
    );
    const sanitizedImg = fragDirect.childNodes[0]!;
    expect(sanitizedImg.getAttribute("src")).toBe("data:text/html,hi");
    expect(sanitizedImg.getAttribute("srcset")).toContain("data:image/svg+xml");
    sanitizeEmbedFragment(fragDirect as unknown as ParentNode);
    expect(sanitizedImg.getAttribute("src")).toBeNull();
    expect(sanitizedImg.getAttribute("srcset")).toBeNull();
    expect(fragDirect.childNodes[1]!.getAttribute("style")).toBe(
      "color: red; width: 45%; --dl-brand: #059669",
    );
    expect(fragDirect.childNodes[2]!.getAttribute("style")).toBeNull();
    expect(fragDirect.childNodes[3]!.getAttribute("style")).toBeNull();

    mountReadOnlyEmbed(el as unknown as HTMLElement, "zh-CN|download:gone", null, "Not found");
    expect(el.dataset.rinEmbedState).toBe("missing");
    expect(el.dataset.rinEmbedMissing).toBe("Not found");
    expect(el.children.length).toBe(0);
  });

  test("preserves plugin-downloads icons, brand badge style, and copy button", () => {
    const el = makeFakeElement("div", { rinEmbed: "download", rinEmbedKey: "starter" });
    mountReadOnlyEmbed(
      el as unknown as HTMLElement,
      "zh-CN|download:starter",
      [
        '<section class="rin-download-card">',
        '<span class="rin-download-counter"><svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4" /></svg><span>1428</span></span>',
        '<div class="rin-download-extract"><button type="button" class="rin-download-copy-btn" aria-label="Copy"><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor"><rect width="14" height="14" x="8" y="8" rx="2" ry="2" /></svg><span>Copy</span></button></div>',
        '<a href="https://example.com/pkg" class="rin-download-mirror-link">',
        '<span class="rin-download-provider-badge" data-provider="aliyun" style="--dl-brand: #059669" aria-hidden="true">',
        '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="currentColor" class="rin-download-provider-svg" aria-hidden="true"><path d="M1 1" fill-rule="evenodd" clip-rule="evenodd" /></svg>',
        "</span>",
        "<span>Aliyun</span></a></section>",
      ].join(""),
      "Missing",
    );

    const allEls = collectElements(el.children[0]!.children[0]!);
    expect(allEls.filter((n) => n.tagName === "SVG").length).toBe(3);

    const badge = allEls.find((n) => n.getAttribute("class") === "rin-download-provider-badge")!;
    expect(badge.getAttribute("style")).toBe("--dl-brand: #059669");

    const providerSvg = allEls.find(
      (n) => n.getAttribute("class") === "rin-download-provider-svg",
    )!;
    expect(providerSvg.getAttribute("xmlns")).toBe("http://www.w3.org/2000/svg");
    expect(providerSvg.getAttribute("viewBox")).toBe("0 0 24 24");
    const providerPath = providerSvg.childNodes[0]!;
    expect(providerPath.getAttribute("fill-rule")).toBe("evenodd");
    expect(providerPath.getAttribute("clip-rule")).toBe("evenodd");

    const copyBtn = allEls.find((n) => n.tagName === "BUTTON")!;
    expect(copyBtn.getAttribute("type")).toBe("button");
    expect(copyBtn.getAttribute("class")).toBe("rin-download-copy-btn");
    expect(collectElements(copyBtn).some((n) => n.tagName === "SVG")).toBe(true);
  });

  test("preserves plugin-polls form structure, option controls, bars, and submit button", () => {
    const el = makeFakeElement("div", { rinEmbed: "poll", rinEmbedKey: "q1" });
    mountReadOnlyEmbed(
      el as unknown as HTMLElement,
      "zh-CN|poll:q1",
      [
        '<section class="rin-poll-card">',
        '<form class="rin-poll-form" action="https://evil.test" method="post">',
        '<label class="rin-poll-option" for="opt-1">',
        '<span class="rin-poll-bar" style="width:45%" aria-hidden="true"></span>',
        '<input id="opt-1" type="radio" name="rin-poll-1" value="1" checked disabled />',
        '<span class="rin-poll-metric" hidden>45%</span>',
        "</label>",
        '<button type="submit" class="rin-poll-submit">Vote</button>',
        "</form></section>",
      ].join(""),
      "Missing",
    );

    const allEls = collectElements(el.children[0]!.children[0]!);
    const form = allEls.find((n) => n.tagName === "FORM")!;
    expect(form.getAttribute("class")).toBe("rin-poll-form");
    expect(form.getAttribute("action")).toBeNull();
    expect(form.getAttribute("method")).toBeNull();

    const label = allEls.find((n) => n.tagName === "LABEL")!;
    expect(label.getAttribute("for")).toBe("opt-1");

    const bar = allEls.find((n) => n.getAttribute("class") === "rin-poll-bar")!;
    expect(bar.getAttribute("style")).toBe("width: 45%");

    const input = allEls.find((n) => n.tagName === "INPUT")!;
    expect(input.getAttribute("type")).toBe("radio");
    expect(input.getAttribute("checked")).toBe("");
    expect(input.getAttribute("disabled")).toBe("");

    const metric = allEls.find((n) => n.getAttribute("class") === "rin-poll-metric")!;
    expect(metric.getAttribute("hidden")).toBe("");

    const submit = allEls.find((n) => n.tagName === "BUTTON")!;
    expect(submit.getAttribute("type")).toBe("submit");
  });

  test("drops unsafe inputs, dangerous button attrs, stray SVG children, and bad xmlns", () => {
    const frag = makeFakeElement("fragment");
    frag.replaceChildren(
      ...parseMiniHtml(
        [
          '<input type="password" name="pw" />',
          '<input type="file" />',
          '<input type="text" value="hi" />',
          '<button type="bogus" formaction="https://evil.test" onclick="x">go</button>',
          '<path d="M0 0" />',
          '<svg xmlns="http://evil.test" viewBox="0 0 24 24"><defs><clipPath id="c"><rect width="10" height="10" /></clipPath></defs><g clip-path="url(#c)"><circle cx="5" cy="5" r="2" /></g><g fill="url(https://evil.test/p)"></g></svg>',
          '<svg viewBox="0 0 24 24"><div><span>nested</span><path d="M1 2" /></div></svg>',
        ].join(""),
      ),
    );

    sanitizeEmbedFragment(frag as unknown as ParentNode);
    const allEls = collectElements(frag);
    const tags = allEls.map((n) => n.tagName.toLowerCase());
    expect(tags).not.toContain("input");
    expect(tags).not.toContain("div");
    expect(tags).not.toContain("span");

    const btn = allEls.find((n) => n.tagName === "BUTTON")!;
    expect(btn.getAttribute("type")).toBeNull();
    expect(btn.getAttribute("formaction")).toBeNull();
    expect(btn.getAttribute("onclick")).toBeNull();

    const svgs = allEls.filter((n) => n.tagName === "SVG");
    expect(svgs.length).toBe(2);
    expect(svgs[0]!.getAttribute("xmlns")).toBeNull();

    const groups = allEls.filter((n) => n.tagName === "G");
    expect(groups[0]!.getAttribute("clip-path")).toBe("url(#c)");
    expect(groups[1]!.getAttribute("fill")).toBeNull();

    // Only the two paths inside <svg> survive; the stray top-level <path> is removed.
    const paths = allEls.filter((n) => n.tagName === "PATH");
    expect(paths.length).toBe(1);
    expect(paths[0]!.getAttribute("d")).toBe("M1 2");
  });

  test("hydrate is a no-op when fetcher is omitted", () => {
    const preview = useEmbedPreview();
    const root = makeFakeElement("div");
    const embed = makeFakeElement("div", { rinEmbed: "download", rinEmbedKey: "kit" });
    root.appendChild(embed);

    preview.hydrate(root as unknown as HTMLElement, { locale: "zh-CN" });
    expect(embed.dataset.rinEmbedState).toBeUndefined();
    expect(embed.dataset.rinEmbedResolved).toBeUndefined();
  });

  test("transitions loading embeds to error state when fetcher rejects", async () => {
    const preview = useEmbedPreview({
      debounceMs: 5,
      errorLabel: () => "Load failed",
      fetcher: async () => {
        throw new Error("network down");
      },
    });
    const root = makeFakeElement("div");
    const embed = makeFakeElement("div", { rinEmbed: "download", rinEmbedKey: "broken" });
    root.appendChild(embed);

    const origWarn = console.warn;
    console.warn = () => {};
    let layoutChanges = 0;
    try {
      preview.hydrate(root as unknown as HTMLElement, {
        locale: "zh-CN",
        onLayoutChange: () => {
          layoutChanges += 1;
        },
      });
      await new Promise((r) => setTimeout(r, 25));
    } finally {
      console.warn = origWarn;
    }

    expect(embed.dataset.rinEmbedState).toBe("error");
    expect(embed.dataset.rinEmbedError).toBe("Load failed");
    expect(embed.dataset.rinEmbedResolved).toBeUndefined();
    expect(layoutChanges).toBe(1);
    preview.dispose();
  });

  test("batches only uncached embeds, deduplicates keys, and reuses cache synchronously", async () => {
    const calls: Array<{ embeds: Array<{ type: string; key: string }>; locale: string }> = [];
    const cssCalls: string[][] = [];
    const preview = useEmbedPreview({
      debounceMs: 5,
      missingLabel: () => "Missing",
      loadStylesheets: async (urls) => {
        cssCalls.push([...urls]);
      },
      fetcher: async (payload): Promise<EmbedPreviewResponse> => {
        calls.push({ embeds: payload.embeds, locale: payload.locale });
        const items: Record<string, string | null> = {};
        for (const ref of payload.embeds) {
          items[`${ref.type}:${ref.key}`] = ref.key === "gone" ? null : `<div>${ref.key}</div>`;
        }
        return { items, stylesheets: ["/assets/plugin-downloads.css"] };
      },
    });

    const root = makeFakeElement("div");
    const embedA1 = makeFakeElement("div", { rinEmbed: "download", rinEmbedKey: "kit" });
    const embedA2 = makeFakeElement("div", { rinEmbed: "download", rinEmbedKey: "kit" });
    const embedB = makeFakeElement("div", { rinEmbed: "poll", rinEmbedKey: "gone" });
    root.appendChild(embedA1);
    root.appendChild(embedA2);
    root.appendChild(embedB);

    let layoutChanges = 0;
    preview.hydrate(root as unknown as HTMLElement, {
      locale: "zh-CN",
      onLayoutChange: () => {
        layoutChanges += 1;
      },
    });

    await new Promise((r) => setTimeout(r, 25));

    expect(calls.length).toBe(1);
    expect(calls[0]!.embeds).toEqual([
      { type: "download", key: "kit" },
      { type: "poll", key: "gone" },
    ]);
    expect(cssCalls).toEqual([["/assets/plugin-downloads.css"]]);
    expect(embedA1.dataset.rinEmbedState).toBe("ready");
    expect(embedA2.dataset.rinEmbedState).toBe("ready");
    expect(embedB.dataset.rinEmbedState).toBe("missing");
    expect(layoutChanges).toBe(1);

    // Calling hydrate again with same resolved elements makes zero extra fetches.
    preview.hydrate(root as unknown as HTMLElement, { locale: "zh-CN" });
    await new Promise((r) => setTimeout(r, 20));
    expect(calls.length).toBe(1);

    // New DOM node for already-cached embed hydrates synchronously with zero network fetch.
    const freshRoot = makeFakeElement("div");
    const freshA = makeFakeElement("div", { rinEmbed: "download", rinEmbedKey: "kit" });
    freshRoot.appendChild(freshA);
    let syncChanges = 0;
    preview.hydrate(freshRoot as unknown as HTMLElement, {
      locale: "zh-CN",
      onLayoutChange: () => {
        syncChanges += 1;
      },
    });
    expect(freshA.dataset.rinEmbedState).toBe("ready");
    expect(syncChanges).toBe(1);
    await new Promise((r) => setTimeout(r, 20));
    expect(calls.length).toBe(1);

    // Adding one uncached key fetches ONLY that new key.
    const freshC = makeFakeElement("div", { rinEmbed: "poll", rinEmbedKey: "new-poll" });
    freshRoot.appendChild(freshC);
    preview.hydrate(freshRoot as unknown as HTMLElement, { locale: "zh-CN" });
    await new Promise((r) => setTimeout(r, 25));
    expect(calls.length).toBe(2);
    expect(calls[1]!.embeds).toEqual([{ type: "poll", key: "new-poll" }]);
    expect(freshC.dataset.rinEmbedState).toBe("ready");

    preview.dispose();
  });

  test("ignores stale responses after dispose", async () => {
    const deferred: { resolve: ((v: EmbedPreviewResponse) => void) | null } = { resolve: null };
    const preview = useEmbedPreview({
      debounceMs: 5,
      fetcher: () =>
        new Promise<EmbedPreviewResponse>((resolve) => {
          deferred.resolve = resolve;
        }),
    });

    const root = makeFakeElement("div");
    const embed = makeFakeElement("div", { rinEmbed: "download", rinEmbedKey: "slow" });
    root.appendChild(embed);

    preview.hydrate(root as unknown as HTMLElement, { locale: "en" });
    await new Promise((r) => setTimeout(r, 15));
    preview.dispose();
    deferred.resolve?.({ items: { "download:slow": "<div>late</div>" } });
    await new Promise((r) => setTimeout(r, 15));

    expect(embed.dataset.rinEmbedState).toBe("loading");
    expect(embed.children.length).toBe(0);
  });
});
