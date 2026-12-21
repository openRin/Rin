import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  clearEmbedPreviewCache,
  type EmbedPreviewResponse,
  mountReadOnlyEmbed,
  useEmbedPreview,
} from "../lib/use-embed-preview.ts";

interface FakeNode {
  tagName?: string;
  className?: string;
  attrs: Map<string, string>;
  dataset: Record<string, string>;
  children: FakeNode[];
  innerHTML: string;
  isConnected: boolean;
  removed?: boolean;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  appendChild(child: FakeNode): void;
  replaceChildren(...next: FakeNode[]): void;
  querySelectorAll(selector: string): FakeNode[];
  remove(): void;
}

function makeFakeElement(tagName: string, dataset: Record<string, string> = {}): FakeNode {
  const el: FakeNode = {
    tagName: tagName.toUpperCase(),
    className: "",
    attrs: new Map(),
    dataset: { ...dataset },
    children: [],
    innerHTML: "",
    isConnected: true,
    setAttribute(name, value) {
      el.attrs.set(name, value);
    },
    getAttribute(name) {
      return el.attrs.get(name) ?? null;
    },
    appendChild(child) {
      el.children.push(child);
    },
    replaceChildren(...next) {
      el.children = [...next];
    },
    querySelectorAll(selector) {
      if (selector === ".rin-embed[data-rin-embed][data-rin-embed-key]") {
        return el.children.filter((c) => Boolean(c.dataset.rinEmbed && c.dataset.rinEmbedKey));
      }
      if (selector === "script") {
        return el.children.filter((c) => c.tagName === "SCRIPT");
      }
      return [];
    },
    remove() {
      el.removed = true;
    },
  };
  return el;
}

const origDocument = globalThis.document;

beforeEach(() => {
  clearEmbedPreviewCache();
  globalThis.document = {
    createElement(tag: string) {
      if (tag === "template") {
        const script = makeFakeElement("script");
        const content = makeFakeElement("fragment");
        content.children = [script];
        const tpl = {
          _html: "",
          content,
          get innerHTML() {
            return tpl._html;
          },
          set innerHTML(val: string) {
            tpl._html = val;
            const hasScript = /<script\b/i.test(val);
            content.children = hasScript ? [script] : [makeFakeElement("div")];
            content.querySelectorAll = (sel: string) =>
              sel === "script" && hasScript
                ? [
                    {
                      ...script,
                      remove() {
                        content.children = content.children.filter((c) => c !== script);
                      },
                    },
                  ]
                : [];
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

describe("useEmbedPreview", () => {
  test("mountReadOnlyEmbed wraps HTML in inert shell, strips scripts, and handles missing state", () => {
    const el = makeFakeElement("div", { rinEmbed: "download", rinEmbedKey: "kit" });
    mountReadOnlyEmbed(
      el as unknown as HTMLElement,
      "zh-CN|download:kit",
      '<script>alert(1)</script><section class="card">Kit</section>',
      "Missing",
    );

    expect(el.dataset.rinEmbedState).toBe("ready");
    expect(el.dataset.rinEmbedResolved).toBe("zh-CN|download:kit");
    expect(el.children.length).toBe(1);
    const shell = el.children[0]!;
    expect(shell.className).toBe("rin-embed-preview-shell");
    expect(shell.getAttribute("inert")).toBe("");
    expect(shell.getAttribute("aria-disabled")).toBe("true");
    const contentFrag = shell.children[0]!;
    expect(contentFrag.children.some((c) => c.tagName === "SCRIPT")).toBe(false);

    mountReadOnlyEmbed(el as unknown as HTMLElement, "zh-CN|download:gone", null, "Not found");
    expect(el.dataset.rinEmbedState).toBe("missing");
    expect(el.dataset.rinEmbedMissing).toBe("Not found");
    expect(el.children.length).toBe(0);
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
    root.children = [embedA1, embedA2, embedB];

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
    freshRoot.children = [freshA];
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
    freshRoot.children.push(freshC);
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
    root.children = [embed];

    preview.hydrate(root as unknown as HTMLElement, { locale: "en" });
    await new Promise((r) => setTimeout(r, 15));
    preview.dispose();
    deferred.resolve?.({ items: { "download:slow": "<div>late</div>" } });
    await new Promise((r) => setTimeout(r, 15));

    expect(embed.dataset.rinEmbedState).toBe("loading");
    expect(embed.children.length).toBe(0);
  });
});
