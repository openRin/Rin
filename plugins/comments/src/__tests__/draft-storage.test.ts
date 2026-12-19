import { describe, expect, test } from "bun:test";
import {
  clearCommentDraft,
  draftStorageKey,
  draftTargetKey,
  legacyDraftStorageKey,
  loadCommentDraft,
  MAX_COMMENT_DRAFTS,
  readLegacyGuestProfile,
  saveCommentDraft,
} from "../island/draft-storage.ts";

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

describe("comments per-target draft storage", () => {
  test("isolates drafts by target and persists across close/reopen", () => {
    const storage = new MemoryStorage();
    expect(draftTargetKey(null)).toBe("root");
    expect(draftTargetKey(42)).toBe("42");

    saveCommentDraft(7, null, "Top-level draft", storage);
    saveCommentDraft(7, 10, "Reply to #10", storage);
    saveCommentDraft(7, 20, "Reply to #20", storage);

    expect(loadCommentDraft(7, null, storage)).toBe("Top-level draft");
    expect(loadCommentDraft(7, 10, storage)).toBe("Reply to #10");
    expect(loadCommentDraft(7, 20, storage)).toBe("Reply to #20");
    expect(loadCommentDraft(7, 99, storage)).toBe("");

    // Clearing submitted target leaves all other targets intact
    clearCommentDraft(7, 10, storage);
    expect(loadCommentDraft(7, 10, storage)).toBe("");
    expect(loadCommentDraft(7, null, storage)).toBe("Top-level draft");
    expect(loadCommentDraft(7, 20, storage)).toBe("Reply to #20");

    // Clearing remaining drafts removes storage key entirely
    clearCommentDraft(7, null, storage);
    clearCommentDraft(7, 20, storage);
    expect(storage.getItem(draftStorageKey(7))).toBeNull();
  });

  test("caps stored drafts at MAX_COMMENT_DRAFTS by evicting oldest target", () => {
    const storage = new MemoryStorage();
    for (let i = 1; i <= MAX_COMMENT_DRAFTS + 3; i += 1) {
      saveCommentDraft(9, i, `draft-${i}`, storage);
    }
    const raw = JSON.parse(storage.getItem(draftStorageKey(9)) ?? "{}") as Record<string, string>;
    expect(Object.keys(raw)).toHaveLength(MAX_COMMENT_DRAFTS);
    expect(loadCommentDraft(9, 1, storage)).toBe("");
    expect(loadCommentDraft(9, 2, storage)).toBe("");
    expect(loadCommentDraft(9, 3, storage)).toBe("");
    expect(loadCommentDraft(9, 4, storage)).toBe("draft-4");
    expect(loadCommentDraft(9, MAX_COMMENT_DRAFTS + 3, storage)).toBe(
      `draft-${MAX_COMMENT_DRAFTS + 3}`,
    );
  });

  test("reads and clears legacy single-key draft and guest profile for root target", () => {
    const storage = new MemoryStorage();
    storage.setItem(
      legacyDraftStorageKey(12),
      JSON.stringify({
        content: "Legacy root draft",
        guestName: "Alice",
        guestEmail: "alice@example.com",
        guestWebsite: "https://alice.dev",
      }),
    );

    expect(loadCommentDraft(12, null, storage)).toBe("Legacy root draft");
    expect(loadCommentDraft(12, 5, storage)).toBe("");
    expect(readLegacyGuestProfile(12, storage)).toEqual({
      guestName: "Alice",
      guestEmail: "alice@example.com",
      guestWebsite: "https://alice.dev",
    });

    saveCommentDraft(12, null, "Updated root draft", storage);
    expect(storage.getItem(legacyDraftStorageKey(12))).toBeNull();
    expect(loadCommentDraft(12, null, storage)).toBe("Updated root draft");
  });

  test("handles corrupted JSON and throwing storage safely", () => {
    const storage = new MemoryStorage();
    storage.setItem(draftStorageKey(3), "{invalid");
    expect(loadCommentDraft(3, null, storage)).toBe("");
    storage.setItem(draftStorageKey(3), '["array"]');
    expect(loadCommentDraft(3, 1, storage)).toBe("");

    const broken: Storage = {
      length: 0,
      clear() {},
      key: () => null,
      getItem() {
        throw new Error("denied");
      },
      setItem() {
        throw new Error("quota");
      },
      removeItem() {
        throw new Error("denied");
      },
    };
    expect(loadCommentDraft(3, null, broken)).toBe("");
    expect(() => saveCommentDraft(3, null, "hi", broken)).not.toThrow();
    expect(() => clearCommentDraft(3, null, broken)).not.toThrow();
  });
});
