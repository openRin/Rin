import { describe, expect, test } from "bun:test";
import {
  readVisitCache,
  runWhenVisible,
  VISIT_DEDUPE_TTL_MS,
  type VisibilityDocument,
  type VisitStorage,
  writeVisitCache,
} from "../visit-beacon.ts";

function createMemoryStorage(): VisitStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

describe("enhancer visit deduplication & visibility gating", () => {
  test("readVisitCache and writeVisitCache handle fresh hits, expiry, corrupt JSON, and throwing storage", () => {
    const storage = createMemoryStorage();
    const now = 1_000_000;

    writeVisitCache(storage, "rin:visit:entry:42", { ts: now, pv: 10, uv: 5 });
    expect(readVisitCache(storage, "rin:visit:entry:42", now + 1000)).toEqual({
      ts: now,
      pv: 10,
      uv: 5,
    });

    // Expired at TTL boundary
    expect(readVisitCache(storage, "rin:visit:entry:42", now + VISIT_DEDUPE_TTL_MS)).toBeNull();

    // Corrupt JSON
    storage.map.set("rin:visit:entry:bad", "{not-json");
    expect(readVisitCache(storage, "rin:visit:entry:bad", now)).toBeNull();

    // Throwing storage
    const brokenStorage: VisitStorage = {
      getItem() {
        throw new Error("blocked");
      },
      setItem() {
        throw new Error("quota");
      },
    };
    expect(() => writeVisitCache(brokenStorage, "k", { ts: now })).not.toThrow();
    expect(readVisitCache(brokenStorage, "k", now)).toBeNull();
  });

  test("runWhenVisible runs immediately when visible and defers until visibilitychange otherwise", () => {
    let calls = 0;
    const visibleDoc: VisibilityDocument = {
      visibilityState: "visible",
      addEventListener() {
        throw new Error("should not attach listener when already visible");
      },
    };
    runWhenVisible(visibleDoc, () => {
      calls += 1;
    });
    expect(calls).toBe(1);

    let state = "prerender";
    const listeners = new Set<() => void>();
    const hiddenDoc: VisibilityDocument = {
      get visibilityState() {
        return state;
      },
      addEventListener(_type, listener) {
        listeners.add(listener);
      },
      removeEventListener(_type, listener) {
        listeners.delete(listener);
      },
    };

    runWhenVisible(hiddenDoc, () => {
      calls += 1;
    });
    expect(calls).toBe(1);
    expect(listeners.size).toBe(1);

    // Transitioning to hidden still does not fire
    state = "hidden";
    for (const listener of [...listeners]) listener();
    expect(calls).toBe(1);
    expect(listeners.size).toBe(1);

    // Transitioning to visible fires once and removes listener
    state = "visible";
    for (const listener of [...listeners]) listener();
    expect(calls).toBe(2);
    expect(listeners.size).toBe(0);
  });
});
