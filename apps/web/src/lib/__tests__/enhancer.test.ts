import { describe, expect, test } from "bun:test";
import { runWhenVisible, type VisibilityDocument } from "../visit-beacon.ts";

describe("enhancer visit visibility gating", () => {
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
