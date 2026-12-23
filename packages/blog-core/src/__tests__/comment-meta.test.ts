import { describe, expect, test } from "bun:test";
import {
  appendCommentMeta,
  appendCommentMetaExtras,
  COMMENT_META_EXTRAS_KEY,
  MAX_COMMENT_META_ITEMS,
  resolveCommentMetaItems,
  sanitizeCommentMetaItems,
} from "../comment-meta.ts";
import type { CommentDTO } from "../contracts/modules.ts";

function makeComment(id = 1, meta?: CommentDTO["meta"]): CommentDTO {
  return {
    id,
    entryId: 10,
    parentId: null,
    authorName: "Alice",
    authorAvatar: null,
    authorWebsite: null,
    isRegisteredUser: false,
    content: "Hello",
    status: "approved",
    createdAt: "2026-12-23T00:00:00.000Z",
    ...(meta ? { meta } : {}),
  };
}

describe("comment metadata helpers", () => {
  test("sanitizes, trims, truncates, deduplicates, and caps at 8 items", () => {
    const items = sanitizeCommentMetaItems([
      { label: "   " },
      { key: "geo", label: "  Tokyo  ", title: "  Japan · Tokyo  " },
      { key: "geo", label: "Tokyo", title: "duplicate" },
      { key: "x".repeat(50), label: "L".repeat(120), title: "T".repeat(250) },
      ...Array.from({ length: 12 }, (_, i) => ({ key: `k${i}`, label: `Item ${i}` })),
    ]);

    expect(items.length).toBe(MAX_COMMENT_META_ITEMS);
    expect(items[0]).toEqual({ key: "geo", label: "Tokyo", title: "Japan · Tokyo" });
    expect(items[1]?.key?.length).toBe(32);
    expect(items[1]?.label.length).toBe(64);
    expect(items[1]?.title?.length).toBe(160);
  });

  test("appendCommentMeta and appendCommentMetaExtras merge order-independently", () => {
    const state: { extras?: Record<string, unknown> } = {};
    appendCommentMetaExtras(state, 42, [{ key: "os", label: "macOS" }]);
    appendCommentMetaExtras(state, 42, [{ key: "geo", label: "Singapore" }]);
    appendCommentMetaExtras(state, 0, [{ key: "bad", label: "Ignored" }]);

    expect(state.extras?.[COMMENT_META_EXTRAS_KEY]).toBeDefined();
    const comment = makeComment(42);
    appendCommentMeta(comment, [
      { key: "browser", label: "Chrome" },
      { key: "os", label: "macOS" },
    ]);

    const merged = resolveCommentMetaItems(comment, state.extras);
    expect(merged).toEqual([
      { key: "browser", label: "Chrome" },
      { key: "os", label: "macOS" },
      { key: "geo", label: "Singapore" },
    ]);

    const empty = makeComment(99, [{ label: "   " }]);
    appendCommentMeta(empty, []);
    expect(empty.meta).toBeUndefined();

    // Non-array corrupted values must not throw
    const badState: { extras?: Record<string, unknown> } = {
      extras: { [COMMENT_META_EXTRAS_KEY]: { 77: "not-an-array" } },
    };
    appendCommentMetaExtras(badState, 77, [{ key: "os", label: "Linux" }]);
    expect(resolveCommentMetaItems(makeComment(77), badState.extras)).toEqual([
      { key: "os", label: "Linux" },
    ]);
  });
});
