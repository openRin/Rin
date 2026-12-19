import { describe, expect, test } from "bun:test";
import { HyperLogLog, updateHll } from "../server/hll.ts";

describe("HyperLogLog", () => {
  test("estimates unique visitors accurately and roundtrips serialization", async () => {
    const hll = new HyperLogLog();
    const encoder = new TextEncoder();

    for (let i = 0; i < 120; i += 1) {
      const digest = await crypto.subtle.digest("SHA-256", encoder.encode(`visitor-${i}`));
      const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
      hll.addHashHex(hex);
      // Duplicate visit should not inflate UV
      hll.addHashHex(hex);
    }

    const estimate = hll.count();
    expect(estimate).toBeGreaterThan(95);
    expect(estimate).toBeLessThan(145);

    const restored = new HyperLogLog(hll.serialize());
    expect(restored.count()).toBe(estimate);
  });

  test("updateHll reports changed=false and preserves serialized string on duplicate visit", async () => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("repeat-user"));
    const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");

    const first = updateHll("", hex);
    expect(first.changed).toBe(true);
    expect(first.estimate).toBeGreaterThanOrEqual(1);
    expect(first.hll.length).toBeGreaterThan(0);

    const second = updateHll(first.hll, hex);
    expect(second.changed).toBe(false);
    expect(second.hll).toBe(first.hll);
    expect(second.estimate).toBe(first.estimate);
  });
});
