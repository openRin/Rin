/** @jsxImportSource @openrin/jsx */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { CommentDTO } from "@openrin/blog-core/contracts";
import { formatDateInTz, formatDateTimeInTz } from "@openrin/blog-core/format-time";
import type { TranslateFn } from "@openrin/i18n/async";
import { renderNode } from "@openrin/jsx";
import type { SsrRegistryService } from "@openrin/plugin-kernel/ssr";
import { appendCommentToThread, resolveCommentsTimeZone } from "../island/island-dom.ts";
import { StaticComments } from "../ssr/StaticComments.tsx";
import { commentsSsrPlugin } from "../ssr.tsx";

const fakeT: TranslateFn = (key) => key;

function makeComment(overrides: Partial<CommentDTO> = {}): CommentDTO {
  return {
    id: 42,
    entryId: 1,
    parentId: null,
    authorName: "Alice",
    authorWebsite: null,
    authorAvatar: null,
    isRegisteredUser: false,
    content: "Midnight test",
    status: "approved",
    createdAt: "2026-12-19T16:30:00.000Z",
    ...overrides,
  };
}

describe("comments timezone formatting", () => {
  test("formatDateTimeInTz and formatDateInTz convert UTC midnight across timezones safely", () => {
    expect(formatDateTimeInTz("2026-12-19T16:30:00.000Z", "Asia/Shanghai")).toBe(
      "2026-12-20 00:30",
    );
    expect(formatDateTimeInTz("2026-12-19T16:30:00.000Z", "Asia/Shanghai", { seconds: true })).toBe(
      "2026-12-20 00:30:00",
    );
    expect(formatDateInTz("2026-12-19T16:30:00.000Z", "Asia/Shanghai")).toBe("2026-12-20");
    expect(formatDateTimeInTz("2026-12-19 16:30:00", "Asia/Shanghai")).toBe("2026-12-20 00:30");
    expect(formatDateTimeInTz("2026-12-19T16:00:00.000Z", "Asia/Shanghai")).toBe(
      "2026-12-20 00:00",
    );
    expect(formatDateTimeInTz("2026-12-19T16:30:00.000Z", "Invalid/Zone")).toBe("2026-12-19 16:30");
    expect(formatDateTimeInTz("not-a-date", "Asia/Shanghai")).toBe("not-a-date");
    expect(formatDateTimeInTz("", "Asia/Shanghai")).toBe("");
    expect(formatDateInTz(null, "Asia/Shanghai")).toBe("");
  });

  test("StaticComments stamps data-rin-timezone and formats SSR comment and reply timestamps", () => {
    const html = renderNode(
      <StaticComments
        entryId={1}
        comments={[
          makeComment({ id: 1 }),
          makeComment({ id: 2, parentId: 1, createdAt: "2026-12-19 16:45:00" }),
        ]}
        locale="en"
        timezone="Asia/Shanghai"
        t={fakeT}
        renderIsland={() => null}
      />,
    );

    expect(html).toContain('data-rin-timezone="Asia/Shanghai"');
    expect(html).toContain('datetime="2026-12-19T16:30:00.000Z">2026-12-20 00:30</time>');
    expect(html).toContain('datetime="2026-12-19 16:45:00">2026-12-20 00:45</time>');
    expect(html).toContain('data-rin-comment-time="2026-12-19T16:30:00.000Z"');
    expect(html).toContain('data-rin-comment-time="2026-12-19 16:45:00"');
  });

  test("commentsSsrPlugin resolves explicit site timezone and defaultLocale fallback", () => {
    let slotHandler: ((ctx: Record<string, unknown>) => unknown) | null = null;
    const fakeSsr = {
      extendPageBatch: () => () => {},
      addSlot: (_name: string, fn: (ctx: Record<string, unknown>) => unknown) => {
        slotHandler = fn;
        return () => {};
      },
    } as unknown as SsrRegistryService;

    commentsSsrPlugin.apply(
      {
        require: () => fakeSsr,
        onDispose: () => {},
      } as never,
      undefined as never,
    );

    expect(slotHandler).not.toBeNull();
    const render = (site: Record<string, unknown>) =>
      renderNode(
        slotHandler!({
          mode: "entry",
          site: { locale: "en", defaultLocale: "zh-CN", t: fakeT, ...site },
          model: { entry: { id: 1 }, comments: [makeComment()] },
          renderIsland: () => null,
        }) as never,
      );

    const zhDefaultHtml = render({});
    expect(zhDefaultHtml).toContain('data-rin-timezone="Asia/Shanghai"');
    expect(zhDefaultHtml).toContain(">2026-12-20 00:30</time>");

    const explicitTzHtml = render({ timezone: "Asia/Tokyo" });
    expect(explicitTzHtml).toContain('data-rin-timezone="Asia/Tokyo"');
    expect(explicitTzHtml).toContain(">2026-12-20 01:30</time>");
  });

  test("appendCommentToThread formats Island comments using data-rin-timezone", () => {
    class FakeNode {}
    class FakeElement extends FakeNode {
      tagName: string;
      className = "";
      id = "";
      hidden = false;
      textContent = "";
      attrs = new Map<string, string>();
      dataset: Record<string, string> = {};
      children: FakeElement[] = [];
      classList = {
        add: (cls: string) => {
          this.className = `${this.className} ${cls}`.trim();
        },
      };

      constructor(tag: string) {
        super();
        this.tagName = tag.toUpperCase();
      }
      setAttribute(name: string, value: string) {
        this.attrs.set(name, value);
        if (name === "id") this.id = value;
        if (name === "class") this.className = value;
      }
      getAttribute(name: string) {
        return this.attrs.get(name) ?? null;
      }
      append(...nodes: Array<FakeElement | string>) {
        for (const node of nodes) {
          this.children.push(
            typeof node === "string"
              ? Object.assign(new FakeElement("#text"), { textContent: node })
              : node,
          );
        }
      }
      appendChild(child: FakeElement) {
        this.children.push(child);
        return child;
      }
      insertBefore(child: FakeElement, ref: FakeElement | null) {
        const idx = ref ? this.children.indexOf(ref) : -1;
        if (idx >= 0) this.children.splice(idx, 0, child);
        else this.children.push(child);
        return child;
      }
      get firstChild(): FakeElement | null {
        return this.children[0] ?? null;
      }
      addEventListener() {}
      scrollIntoView() {}
      querySelector(): FakeElement | null {
        return null;
      }
    }

    const findByTag = (node: FakeElement, tag: string): FakeElement | null => {
      if (node.tagName === tag.toUpperCase()) return node;
      for (const child of node.children) {
        const match = findByTag(child, tag);
        if (match) return match;
      }
      return null;
    };

    const root = new FakeElement("section");
    root.dataset.rinTimezone = "Asia/Shanghai";
    const list = new FakeElement("ol");
    list.dataset.rinCommentSort = "newest";

    const prevDocument = globalThis.document;
    const prevNode = globalThis.Node;
    globalThis.Node = FakeNode as unknown as typeof Node;
    globalThis.document = {
      createElement: (tag: string) => new FakeElement(tag),
      createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
      createTextNode: (text: string) =>
        Object.assign(new FakeElement("#text"), { textContent: text }),
      getElementById: () => null,
      querySelector: (selector: string) => {
        if (selector === "[data-rin-comments-root]") return root;
        if (selector === "[data-rin-static-comments]") return list;
        return null;
      },
    } as unknown as Document;

    try {
      expect(resolveCommentsTimeZone(root as unknown as HTMLElement)).toBe("Asia/Shanghai");
      const appended = appendCommentToThread(makeComment({ id: 99 }), fakeT, undefined, {
        scroll: false,
      });
      expect(appended).toBe(true);
      const li = list.children[0];
      expect(li?.dataset.rinCommentTime).toBe("2026-12-19T16:30:00.000Z");
      const timeEl = li ? findByTag(li, "time") : null;
      expect(timeEl?.getAttribute("datetime")).toBe("2026-12-19T16:30:00.000Z");
      expect(timeEl?.children.map((c) => c.textContent).join("")).toBe("2026-12-20 00:30");
    } finally {
      globalThis.document = prevDocument;
      globalThis.Node = prevNode;
    }
  });

  test("admin comment cards use timezone-aware formatter instead of raw UTC slicing", () => {
    const itemCard = readFileSync(resolve(import.meta.dir, "../admin/CommentItemCard.vue"), "utf8");
    const summaries = readFileSync(
      resolve(import.meta.dir, "../admin/CommentEntrySummariesList.vue"),
      "utf8",
    );
    expect(itemCard).not.toContain("formatIsoDateTime");
    expect(itemCard).toContain("formatDateTimeInTz(comment.createdAt, activeTimeZone");
    expect(summaries).not.toContain("formatIsoDateTime");
    expect(summaries).toContain("formatDateTimeInTz(entry.latestCommentAt, activeTimeZone");
  });
});
