import { afterEach, describe, expect, test } from "bun:test";
import type { CommentDTO } from "@openrin/blog-core/contracts";
import { loadCommentsPublicTranslator } from "../i18n/island-async.ts";
import { appendCommentToThread } from "../island/island-dom.ts";
import {
  loadPendingComments,
  PENDING_COMMENT_TTL_MS,
  pendingCommentsStorageKey,
  pruneApprovedPendingComments,
  savePendingComment,
} from "../island/pending-storage.ts";

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

class MiniNode {
  parentElement: MiniElement | null = null;
}

class MiniElement extends MiniNode {
  tagName: string;
  id = "";
  className = "";
  hidden = false;
  dataset: Record<string, string> = {};
  attributes = new Map<string, string>();
  children: Array<MiniElement | string> = [];
  scrolled = false;
  classList = {
    add: (...names: string[]) => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const n of names) set.add(n);
      this.className = [...set].join(" ");
    },
  };

  constructor(tag: string) {
    super();
    this.tagName = tag.toLowerCase();
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === "id") this.id = value;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  append(...nodes: Array<MiniElement | string>): void {
    for (const node of nodes) {
      if (node instanceof MiniElement) {
        node.parentElement = this;
      }
      this.children.push(node);
    }
  }

  appendChild(node: MiniElement): MiniElement {
    this.append(node);
    return node;
  }

  get firstChild(): MiniElement | string | null {
    return this.children[0] ?? null;
  }

  insertBefore(node: MiniElement, ref: MiniElement | string | null): MiniElement {
    node.parentElement = this;
    if (ref === null) {
      this.children.push(node);
      return node;
    }
    const idx = this.children.indexOf(ref);
    if (idx === -1) {
      this.children.push(node);
    } else {
      this.children.splice(idx, 0, node);
    }
    return node;
  }

  scrollIntoView(): void {
    this.scrolled = true;
  }

  get textContent(): string {
    return this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join("");
  }

  matchesSelector(selector: string): boolean {
    if (selector === "article") return this.tagName === "article";
    if (selector === "[data-rin-comment-item]") return "rinCommentItem" in this.dataset;
    if (selector === "[data-rin-comment-replies]") return "rinCommentReplies" in this.dataset;
    if (selector === "[data-rin-comments-empty]") return "rinCommentsEmpty" in this.dataset;
    if (selector === "[data-rin-static-comments]") return "rinStaticComments" in this.dataset;
    if (selector === "[data-rin-comments-root]") return "rinCommentsRoot" in this.dataset;
    return false;
  }

  closest(selector: string): MiniElement | null {
    let cur: MiniElement | null = this;
    while (cur) {
      if (cur.matchesSelector(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelector(selector: string): MiniElement | null {
    if (selector.startsWith(":scope > ")) {
      const inner = selector.slice(":scope > ".length);
      for (const child of this.children) {
        if (child instanceof MiniElement && child.matchesSelector(inner)) return child;
      }
      return null;
    }
    for (const child of this.children) {
      if (!(child instanceof MiniElement)) continue;
      if (child.matchesSelector(selector)) return child;
      const hit = child.querySelector(selector);
      if (hit) return hit;
    }
    return null;
  }

  findById(id: string): MiniElement | null {
    if (this.id === id) return this;
    for (const child of this.children) {
      if (!(child instanceof MiniElement)) continue;
      const hit = child.findById(id);
      if (hit) return hit;
    }
    return null;
  }

  findAll(predicate: (el: MiniElement) => boolean, out: MiniElement[] = []): MiniElement[] {
    if (predicate(this)) out.push(this);
    for (const child of this.children) {
      if (child instanceof MiniElement) child.findAll(predicate, out);
    }
    return out;
  }
}

function makeComment(overrides: Partial<CommentDTO> = {}): CommentDTO {
  return {
    id: 101,
    entryId: 7,
    parentId: null,
    authorName: "Alice",
    authorAvatar: null,
    authorWebsite: null,
    isRegisteredUser: false,
    content: "Waiting for approval",
    status: "pending",
    createdAt: "2026-12-18T12:00:00.000Z",
    ...overrides,
  };
}

const origDocument = globalThis.document;
const origNode = globalThis.Node;

afterEach(() => {
  if (origDocument === undefined) {
    delete (globalThis as Record<string, unknown>).document;
  } else {
    globalThis.document = origDocument;
  }
  if (origNode === undefined) {
    delete (globalThis as Record<string, unknown>).Node;
  } else {
    globalThis.Node = origNode;
  }
});

function installMiniDom() {
  const root = new MiniElement("section");
  root.dataset.rinCommentsRoot = "";
  const empty = new MiniElement("p");
  empty.dataset.rinCommentsEmpty = "";
  root.append(empty);

  (globalThis as Record<string, unknown>).Node = MiniNode;
  (globalThis as Record<string, unknown>).document = {
    createElement: (tag: string) => new MiniElement(tag),
    createElementNS: (_ns: string, tag: string) => new MiniElement(tag),
    getElementById: (id: string) => root.findById(id),
    querySelector: (selector: string) =>
      root.matchesSelector(selector) ? root : root.querySelector(selector),
  };

  return { root, empty };
}

describe("comments local pending preview (#612)", () => {
  test("saves pending comments, drops items older than 7 days, and prunes approved IDs from storage", () => {
    const storage = new MemoryStorage();
    const baseTime = 1_700_000_000_000;
    const key = pendingCommentsStorageKey(42);

    const c1 = makeComment({ id: 10, entryId: 42, content: "First pending" });
    const c2 = makeComment({ id: 11, entryId: 42, content: "Second pending" });

    savePendingComment(42, c1, undefined, baseTime, storage);
    savePendingComment(42, c2, "Bob", baseTime + 60_000, storage);
    expect(loadPendingComments(42, baseTime + 120_000, storage)).toHaveLength(2);

    // After 7 days + 1ms since c1 (but <7d since c2), c1 expires while c2 remains
    const afterExpiry = loadPendingComments(42, baseTime + PENDING_COMMENT_TTL_MS + 1, storage);
    expect(afterExpiry.map((r) => r.comment.id)).toEqual([11]);
    expect(JSON.parse(storage.getItem(key) ?? "[]")).toHaveLength(1);

    // Once approved comment #11 appears in SSR DOM, auto-prune clears storage completely
    const approvedIds = new Set<number>([11]);
    const remaining = pruneApprovedPendingComments(
      42,
      (id) => approvedIds.has(id),
      baseTime + PENDING_COMMENT_TTL_MS + 2,
      storage,
    );
    expect(remaining).toEqual([]);
    expect(storage.getItem(key)).toBeNull();
  });

  test("handles private-browsing storage errors gracefully without throwing", () => {
    const brokenStorage = {
      length: 0,
      clear() {},
      key: () => null,
      getItem() {
        throw new Error("SecurityError");
      },
      setItem() {
        throw new Error("QuotaExceededError");
      },
      removeItem() {
        throw new Error("SecurityError");
      },
    } satisfies Storage;

    expect(loadPendingComments(1, Date.now(), brokenStorage)).toEqual([]);
    expect(() =>
      savePendingComment(1, makeComment(), undefined, Date.now(), brokenStorage),
    ).not.toThrow();
  });

  test("renders top-level and nested pending comments with pendingBadge, no reply button, and hides empty state", async () => {
    const { root, empty } = installMiniDom();
    const t = await loadCommentsPublicTranslator("zh-CN");

    // 1. Render an approved parent comment first
    const approvedParent = makeComment({
      id: 1,
      status: "approved",
      authorName: "Owner",
      content: "Approved parent",
    });
    expect(
      appendCommentToThread(approvedParent, t, undefined, { pending: false, scroll: false }),
    ).toBe(true);
    expect(empty.hidden).toBe(true);

    const parentEl = root.findById("comment-1")!;
    expect(parentEl.dataset.rinCommentPending).toBeUndefined();
    expect(parentEl.findAll((el) => "rinCommentReplyBtn" in el.dataset)).toHaveLength(1);

    // 2. Render a top-level pending comment -> pending attr, badge, NO reply button
    const topPending = makeComment({ id: 2, parentId: null, content: "Top pending comment" });
    expect(appendCommentToThread(topPending, t, undefined, { pending: true, scroll: true })).toBe(
      true,
    );
    const topEl = root.findById("comment-2")!;
    expect(topEl.dataset.rinCommentPending).toBe("true");
    expect(topEl.scrolled).toBe(true);
    expect(topEl.textContent).toContain("待审核");
    expect(topEl.findAll((el) => "rinCommentReplyBtn" in el.dataset)).toHaveLength(0);

    // 3. Render a nested pending reply under approved parent #1
    const replyPending = makeComment({
      id: 3,
      parentId: 1,
      authorName: "Guest",
      content: "Pending reply",
    });
    expect(appendCommentToThread(replyPending, t, "Owner", { pending: true, scroll: false })).toBe(
      true,
    );
    const replyEl = root.findById("comment-3")!;
    expect(replyEl.dataset.rinCommentPending).toBe("true");
    expect(replyEl.scrolled).toBe(false);
    expect(replyEl.textContent).toContain("待审核");
    expect(replyEl.findAll((el) => "rinCommentReplyBtn" in el.dataset)).toHaveLength(0);
    expect(parentEl.findById("comment-3")).toBe(replyEl);

    // 4. Duplicate append is a no-op
    expect(appendCommentToThread(replyPending, t, "Owner", { pending: true, scroll: false })).toBe(
      false,
    );

    // 5. Prune check recognizes approved SSR node (#1) but preserves pending DOM nodes (#2, #3)
    const storage = new MemoryStorage();
    savePendingComment(7, approvedParent, undefined, 1000, storage);
    savePendingComment(7, topPending, undefined, 1000, storage);
    savePendingComment(7, replyPending, "Owner", 1000, storage);
    const afterPrune = pruneApprovedPendingComments(
      7,
      (id) => {
        const el = root.findById(`comment-${id}`);
        return Boolean(el && el.dataset.rinCommentPending !== "true");
      },
      2000,
      storage,
    );
    expect(afterPrune.map((r) => r.comment.id)).toEqual([2, 3]);
  });
});
