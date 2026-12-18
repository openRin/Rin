import { describe, expect, test } from "bun:test";
import { HyperLogLog } from "../server/hll.ts";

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
});
