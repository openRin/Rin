import { describe, expect, test } from "bun:test";
import {
  COMMENT_GUEST_PROFILE_KEY,
  loadGuestProfile,
  saveGuestProfile,
} from "../island/guest-profile-storage.ts";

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

describe("comments guest profile storage", () => {
  test("saves trimmed guest identity globally and persists across different entries and draft clears", () => {
    const storage = new MemoryStorage();

    expect(loadGuestProfile(storage)).toEqual({
      guestName: "",
      guestEmail: "",
      guestWebsite: "",
    });

    // Save on entry #101 with surrounding whitespace
    storage.setItem("rin-comment-draft-101", JSON.stringify({ content: "First post comment" }));
    saveGuestProfile(
      {
        guestName: "  Alice  ",
        guestEmail: " alice@example.com ",
        guestWebsite: " https://alice.dev ",
      },
      storage,
    );

    // Submitting entry #101 clears only its per-entry draft
    storage.removeItem("rin-comment-draft-101");
    expect(storage.getItem("rin-comment-draft-101")).toBeNull();

    // Navigating to entry #202 loads the exact same global guest profile
    storage.setItem("rin-comment-draft-202", JSON.stringify({ content: "Second post draft" }));
    expect(loadGuestProfile(storage)).toEqual({
      guestName: "Alice",
      guestEmail: "alice@example.com",
      guestWebsite: "https://alice.dev",
    });
    expect(storage.getItem(COMMENT_GUEST_PROFILE_KEY)).toBe(
      JSON.stringify({
        guestName: "Alice",
        guestEmail: "alice@example.com",
        guestWebsite: "https://alice.dev",
      }),
    );
  });

  test("removes storage key when all three fields are empty or whitespace-only", () => {
    const storage = new MemoryStorage();

    saveGuestProfile({ guestName: "Bob", guestEmail: "", guestWebsite: "" }, storage);
    expect(storage.getItem(COMMENT_GUEST_PROFILE_KEY)).not.toBeNull();

    saveGuestProfile({ guestName: "   ", guestEmail: "\t", guestWebsite: "" }, storage);
    expect(storage.getItem(COMMENT_GUEST_PROFILE_KEY)).toBeNull();
    expect(loadGuestProfile(storage)).toEqual({
      guestName: "",
      guestEmail: "",
      guestWebsite: "",
    });
  });

  test("handles private-browsing storage errors without throwing", () => {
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

    expect(loadGuestProfile(brokenStorage)).toEqual({
      guestName: "",
      guestEmail: "",
      guestWebsite: "",
    });
    expect(() =>
      saveGuestProfile(
        { guestName: "Alice", guestEmail: "a@b.c", guestWebsite: "https://a.example" },
        brokenStorage,
      ),
    ).not.toThrow();
    expect(() =>
      saveGuestProfile({ guestName: "", guestEmail: "", guestWebsite: "" }, brokenStorage),
    ).not.toThrow();
  });

  test("falls back cleanly to empty strings on corrupted or non-object JSON", () => {
    const storage = new MemoryStorage();

    for (const raw of ["{broken json", "null", "42", '["a","b"]', '"str"']) {
      storage.setItem(COMMENT_GUEST_PROFILE_KEY, raw);
      expect(loadGuestProfile(storage)).toEqual({
        guestName: "",
        guestEmail: "",
        guestWebsite: "",
      });
    }

    // Partial or wrongly-typed fields keep valid strings and sanitize invalid ones
    storage.setItem(
      COMMENT_GUEST_PROFILE_KEY,
      JSON.stringify({ guestName: "Carol", guestEmail: 123, guestWebsite: null }),
    );
    expect(loadGuestProfile(storage)).toEqual({
      guestName: "Carol",
      guestEmail: "",
      guestWebsite: "",
    });
  });
});
