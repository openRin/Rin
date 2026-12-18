import { describe, expect, test } from "bun:test";
import {
  generateKeyBetween,
  generateNKeysBetween,
  isValidOrderKey,
} from "../lib/fractional-index.ts";

describe("fractional-index (base-62 lexicographic rank keys)", () => {
  test("initial key, head prepend, tail append, and midpoint obey strict lexicographic order", () => {
    const first = generateKeyBetween(null, null);
    expect(first).toBe("a0");
    expect(isValidOrderKey(first)).toBe(true);

    const before = generateKeyBetween(null, first);
    const after = generateKeyBetween(first, null);
    expect(before < first).toBe(true);
    expect(first < after).toBe(true);

    const mid1 = generateKeyBetween(first, after);
    expect(first < mid1).toBe(true);
    expect(mid1 < after).toBe(true);
    expect(isValidOrderKey(mid1)).toBe(true);

    const mid2 = generateKeyBetween(first, mid1);
    expect(first < mid2).toBe(true);
    expect(mid2 < mid1).toBe(true);
  });

  test("50 consecutive tail insertions remain strictly ordered and compact", () => {
    const keys: string[] = [];
    let prev: string | null = null;
    for (let i = 0; i < 50; i += 1) {
      const next = generateKeyBetween(prev, null);
      expect(next.length).toBeGreaterThan(0);
      expect(isValidOrderKey(next)).toBe(true);
      if (prev !== null) expect(prev < next).toBe(true);
      keys.push(next);
      prev = next;
    }
    expect(new Set(keys).size).toBe(50);
    expect([...keys].sort()).toEqual(keys);
    expect(keys[keys.length - 1]!.length).toBeLessThanOrEqual(4);
  });

  test("50 consecutive head insertions remain strictly ordered and compact", () => {
    const keys: string[] = [];
    let nextKey: string | null = null;
    for (let i = 0; i < 50; i += 1) {
      const prev = generateKeyBetween(null, nextKey);
      expect(prev.length).toBeGreaterThan(0);
      expect(isValidOrderKey(prev)).toBe(true);
      if (nextKey !== null) expect(prev < nextKey).toBe(true);
      keys.unshift(prev);
      nextKey = prev;
    }
    expect(new Set(keys).size).toBe(50);
    expect([...keys].sort()).toEqual(keys);
    expect(keys[0]!.length).toBeLessThanOrEqual(4);
  });

  test("50 consecutive midpoint insertions in the same gap preserve a < mid < b without duplicates", () => {
    const low = generateKeyBetween(null, null);
    let high = generateKeyBetween(low, null);
    const inserted: string[] = [];

    for (let i = 0; i < 50; i += 1) {
      const mid = generateKeyBetween(low, high);
      expect(mid.length).toBeGreaterThan(0);
      expect(isValidOrderKey(mid)).toBe(true);
      expect(low < mid).toBe(true);
      expect(mid < high).toBe(true);
      inserted.push(mid);
      high = mid;
    }

    expect(new Set(inserted).size).toBe(50);
    const reversed = [...inserted].reverse();
    expect([...reversed].sort()).toEqual(reversed);
  });

  test("handles boundary transitions across az->b00, Z0->Yzz, and fractional bounds", () => {
    const afterAz = generateKeyBetween("az", null);
    expect("az" < afterAz).toBe(true);
    expect(afterAz).toBe("b00");

    const beforeB00 = generateKeyBetween(null, "b00");
    expect(beforeB00).toBe("az");
    expect(beforeB00 < "b00").toBe(true);

    const beforeZ0 = generateKeyBetween(null, "Z0");
    expect(beforeZ0).toBe("Yzz");
    expect(beforeZ0 < "Z0").toBe(true);

    const betweenFraction = generateKeyBetween("a0V", "a1");
    expect("a0V" < betweenFraction).toBe(true);
    expect(betweenFraction < "a1").toBe(true);

    const beforeFraction = generateKeyBetween(null, "a0V");
    expect(beforeFraction).toBe("a0");
    expect(beforeFraction < "a0V").toBe(true);
  });

  test("generateNKeysBetween generates strictly increasing balanced keys", () => {
    const initial = generateNKeysBetween(null, null, 25);
    expect(initial).toHaveLength(25);
    expect(new Set(initial).size).toBe(25);
    expect([...initial].sort()).toEqual(initial);

    const between = generateNKeysBetween(initial[4]!, initial[5]!, 10);
    expect(between).toHaveLength(10);
    expect(initial[4]! < between[0]!).toBe(true);
    expect(between[9]! < initial[5]!).toBe(true);
    expect([...between].sort()).toEqual(between);

    const prepended = generateNKeysBetween(null, initial[0]!, 5);
    expect(prepended).toHaveLength(5);
    expect(prepended[4]! < initial[0]!).toBe(true);
    expect([...prepended].sort()).toEqual(prepended);

    expect(generateNKeysBetween(null, null, 0)).toEqual([]);
  });

  test("rejects invalid ordering or malformed keys", () => {
    expect(() => generateKeyBetween("a1", "a0")).toThrow();
    expect(() => generateKeyBetween("a0", "a0")).toThrow();
    expect(() => generateKeyBetween("", "a0")).toThrow();
    expect(() => generateKeyBetween("a00", "a1")).toThrow();
    expect(isValidOrderKey("")).toBe(false);
    expect(isValidOrderKey("a00")).toBe(false);
    expect(isValidOrderKey("0a")).toBe(false);
  });
});
