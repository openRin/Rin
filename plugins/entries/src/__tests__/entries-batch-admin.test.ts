import { describe, expect, test } from "bun:test";
import type { AdminEntryListItemDTO } from "@openrin/blog-core/contracts";
import { applyEntryBatchAction } from "../admin/api.ts";

function makeEntry(overrides: Partial<AdminEntryListItemDTO> = {}): AdminEntryListItemDTO {
  return {
    id: 1,
    slug: "hello",
    type: "post",
    status: "draft",
    pinned: false,
    listed: true,
    allowRawHtml: false,
    hasPassword: false,
    coverImage: null,
    publishedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    authorId: 1,
    authorName: "Admin",
    translations: [],
    tagSlugs: [],
    ...overrides,
  };
}

describe("applyEntryBatchAction", () => {
  const nowIso = "2026-12-23T08:00:00.000Z";

  test("publish sets status, publishedAt if missing, and updatedAt", () => {
    const next = applyEntryBatchAction(makeEntry(), "publish", nowIso);
    expect(next.status).toBe("published");
    expect(next.publishedAt).toBe(nowIso);
    expect(next.updatedAt).toBe(nowIso);

    const existingPub = "2026-02-01T00:00:00.000Z";
    const kept = applyEntryBatchAction(makeEntry({ publishedAt: existingPub }), "publish", nowIso);
    expect(kept.publishedAt).toBe(existingPub);
  });

  test("unpublish moves entry to draft and updates updatedAt", () => {
    const next = applyEntryBatchAction(makeEntry({ status: "published" }), "unpublish", nowIso);
    expect(next.status).toBe("draft");
    expect(next.updatedAt).toBe(nowIso);
  });

  test("pin and unpin toggle pinned flag and update updatedAt", () => {
    const pinned = applyEntryBatchAction(makeEntry({ pinned: false }), "pin", nowIso);
    expect(pinned.pinned).toBe(true);
    expect(pinned.updatedAt).toBe(nowIso);

    const unpinned = applyEntryBatchAction(pinned, "unpin", nowIso);
    expect(unpinned.pinned).toBe(false);
    expect(unpinned.updatedAt).toBe(nowIso);
  });

  test("enableRawHtml and disableRawHtml toggle allowRawHtml and update updatedAt", () => {
    const enabled = applyEntryBatchAction(
      makeEntry({ allowRawHtml: false }),
      "enableRawHtml",
      nowIso,
    );
    expect(enabled.allowRawHtml).toBe(true);
    expect(enabled.updatedAt).toBe(nowIso);

    const disabled = applyEntryBatchAction(enabled, "disableRawHtml", nowIso);
    expect(disabled.allowRawHtml).toBe(false);
    expect(disabled.updatedAt).toBe(nowIso);
  });
});
