import { describe, expect, test } from "bun:test";
import { buildApplyPayload, buildReviewItem } from "../lib/ai-translate-review.ts";

describe("ai-translate-review", () => {
  test("builds block review items and merges accepted changes", () => {
    const item = buildReviewItem(
      "en",
      "blocks",
      { title: "Hello", contentMd: "Block A\n\nBlock B" },
      { blocks: ["Translated B"] },
      [1],
    );
    expect(item.blocks).toHaveLength(1);
    expect(item.blocks[0]?.originalText).toBe("Block B");

    const applied = buildApplyPayload(item);
    expect(applied.contentMd).toBe("Block A\n\nTranslated B");
  });
});
