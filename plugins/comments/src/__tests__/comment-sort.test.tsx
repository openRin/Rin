/** @jsxImportSource @openrin/jsx */
import { describe, expect, test } from "bun:test";
import type { CommentDTO } from "@openrin/blog-core/contracts";
import type { TranslateFn } from "@openrin/i18n/async";
import { renderNode } from "@openrin/jsx";
import { compareCommentItems, sortCommentList } from "../island/comment-sort.ts";
import { StaticComments } from "../ssr/StaticComments.tsx";

const fakeT: TranslateFn = (key) => key;

function makeComment(overrides: Partial<CommentDTO> & Pick<CommentDTO, "id">): CommentDTO {
  return {
    entryId: 1,
    parentId: null,
    authorName: `User ${overrides.id}`,
    authorWebsite: null,
    authorAvatar: null,
    isRegisteredUser: false,
    content: `Body ${overrides.id}`,
    status: "approved",
    createdAt: "2026-04-01T10:00:00.000Z",
    ...overrides,
  };
}

function renderComments(comments: CommentDTO[]): string {
  return renderNode(
    <StaticComments
      entryId={1}
      comments={comments}
      locale="en"
      t={fakeT}
      renderIsland={() => null}
    />,
  );
}

describe("comments default newest-first & sort toggle", () => {
  test("SSR orders top-level comments newest-first while keeping nested replies ascending", () => {
    const html = renderComments([
      makeComment({ id: 1, createdAt: "2026-04-01T10:00:00.000Z" }),
      makeComment({ id: 2, createdAt: "2026-04-03T10:00:00.000Z" }),
      makeComment({ id: 3, parentId: 1, createdAt: "2026-04-01T11:00:00.000Z" }),
      makeComment({ id: 4, parentId: 1, createdAt: "2026-04-01T12:00:00.000Z" }),
      makeComment({ id: 5, createdAt: "2026-04-03T10:00:00.000Z" }),
    ]);

    expect(html).toContain('data-rin-comment-sort="newest"');
    expect(html).toContain("data-rin-comments-sort-btn");
    expect(html).toContain('data-sort="newest"');
    expect(html).toContain("comments.sortNewest");

    const pos5 = html.indexOf('id="comment-5"');
    const pos2 = html.indexOf('id="comment-2"');
    const pos1 = html.indexOf('id="comment-1"');
    const pos3 = html.indexOf('id="comment-3"');
    const pos4 = html.indexOf('id="comment-4"');

    // Same timestamp tie-breaks by higher id first when newest-first
    expect(pos5).toBeLessThan(pos2);
    expect(pos2).toBeLessThan(pos1);
    // Replies under comment 1 remain chronological (ascending)
    expect(pos3).toBeLessThan(pos4);
    expect(html).toContain('data-rin-comment-time="2026-04-03T10:00:00.000Z"');
    expect(html).toContain('data-rin-comment-id="5"');
  });

  test("omits sort toggle button when there is 0 or 1 top-level comment", () => {
    const emptyHtml = renderComments([]);
    expect(emptyHtml).not.toContain("data-rin-comments-sort-btn");

    const singleRootHtml = renderComments([
      makeComment({ id: 1, createdAt: "2026-04-01T10:00:00.000Z" }),
      makeComment({ id: 2, parentId: 1, createdAt: "2026-04-01T11:00:00.000Z" }),
    ]);
    expect(singleRootHtml).not.toContain("data-rin-comments-sort-btn");
  });

  test("compareCommentItems and sortCommentList toggle newest <-> oldest cleanly", () => {
    const makeItem = (id: number, time: string) =>
      ({
        dataset: { rinCommentId: String(id), rinCommentTime: time },
        hasAttribute: (name: string) => name === "data-rin-comment-item",
      }) as unknown as HTMLLIElement;

    const a = makeItem(1, "2026-04-01T10:00:00.000Z");
    const b = makeItem(2, "2026-04-02T10:00:00.000Z");
    const c = makeItem(3, "2026-04-02T10:00:00.000Z");

    expect(compareCommentItems(c, b, "newest")).toBeLessThan(0);
    expect(compareCommentItems(b, a, "newest")).toBeLessThan(0);
    expect(compareCommentItems(a, b, "oldest")).toBeLessThan(0);
    expect(compareCommentItems(b, c, "oldest")).toBeLessThan(0);

    const prevHTMLElement = globalThis.HTMLElement;
    class FakeHTMLElement {}
    globalThis.HTMLElement = FakeHTMLElement as unknown as typeof HTMLElement;
    try {
      const items = [
        Object.assign(new FakeHTMLElement(), makeItem(1, "2026-04-01T10:00:00.000Z")),
        Object.assign(new FakeHTMLElement(), makeItem(2, "2026-04-03T10:00:00.000Z")),
      ];
      const appended: unknown[] = [];
      const fakeList = {
        children: items,
        dataset: { rinCommentSort: "newest" },
        appendChild(node: unknown) {
          appended.push(node);
        },
      } as unknown as HTMLOListElement;

      sortCommentList(fakeList, "oldest");
      expect(fakeList.dataset.rinCommentSort).toBe("oldest");
      expect(appended).toEqual([items[0], items[1]]);

      appended.length = 0;
      sortCommentList(fakeList, "newest");
      expect(fakeList.dataset.rinCommentSort).toBe("newest");
      expect(appended).toEqual([items[1], items[0]]);
    } finally {
      globalThis.HTMLElement = prevHTMLElement;
    }
  });
});
